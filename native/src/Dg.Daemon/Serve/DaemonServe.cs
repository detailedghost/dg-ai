using System.Diagnostics;
using System.Globalization;
using System.Net.Sockets;
using Dg.Core.Abstractions;
using Dg.Core.Config;
using Dg.Core.Daemon;
using Dg.Core.Paths;
using Dg.Core.Redact;
using Dg.Daemon.Config;
using Dg.Daemon.Crypto;
using Dg.Daemon.DgDb;
using Dg.Daemon.Errors;
using Dg.Daemon.Gate;
using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.Jobs;
using Dg.Daemon.Log;
using Dg.Daemon.Runtime;
using Dg.Daemon.Sessions;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Serve;

public static class DaemonServe
{
    private static readonly TimeSpan HostStopBudget = TimeSpan.FromSeconds(5);

    public static async ValueTask<int> RunAsync(ServeOptions options, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(options);
        try
        {
            return await StartAsync(options, ct).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            return 0;
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return Report(options, ExitCodeOf(ex), ex.Message);
        }
    }

    public static int ExitCodeOf(Exception failure) =>
        failure switch
        {
            DaemonCliException cli => cli.ExitCode,
            KeychainUnreachableException => DaemonExitCodes.KeychainUnreachable,
            DekUnavailableException { KeychainUnreachable: true } => DaemonExitCodes.KeychainUnreachable,
            _ => DaemonExitCodes.GeneralFailure,
        };

    private static int Report(ServeOptions options, int code, string message)
    {
        var text = Redaction.Text(message);
        options.Error.WriteLine($"dg daemon: {text}");
        options.Error.Flush();
        DaemonStartFailure.TryWrite(options.Env, code, text);
        return code;
    }

    private static async Task<int> StartAsync(ServeOptions options, CancellationToken ct)
    {
        if (ServeTimeZone.Resolve(options.Env) is not { } zone)
            return ExitCodes.NotNative;
        var paths = DgPaths.Resolve(DgPathSeams.Current(options.Env)).GetOrThrow();
        var clock = options.Time ?? TimeProvider.System;
        var force = DaemonGate.IsForced(options.Env);
        BreakerDecision? early = null;
        if (File.Exists(BreakerStore.PathFor(paths)))
        {
            early = await BreakerStore.BeginAsync(paths, clock, DaemonBuild.PackageVersion, force, ct).ConfigureAwait(false);
            if (early.Refused)
                return Refuse(options);
        }
        var wslMode = WslGuard.Check(options.Env, options.IsWsl);
        var context = new PrestartContext(paths, options.Env, options.CoreRunner, TimeProvider.System)
        {
            ActiveDaemonPath = options.ActiveDaemonPath,
        };
        PrestartResult prestart;
        try
        {
            prestart = await PrestartGate.RunAsync(context, ct).ConfigureAwait(false);
        }
        catch (DaemonCliException) when (early is not null)
        {
            await ForgetStartAsync(paths, early.File.Starts[^1]).ConfigureAwait(false);
            throw;
        }
        if (prestart.Exit is { } prestartExit)
        {
            if (early is not null)
                await ForgetStartAsync(paths, early.File.Starts[^1]).ConfigureAwait(false);
            return prestartExit;
        }
        var breaker = early ?? await BreakerStore.BeginAsync(paths, clock, DaemonBuild.PackageVersion, force, ct).ConfigureAwait(false);
        if (breaker.Refused)
            return Refuse(options);
        var (exit, counts) = await StartCountedAsync(options, paths, zone, wslMode, prestart, ct).ConfigureAwait(false);
        if (!counts)
            await ForgetStartAsync(paths, breaker.File.Starts[^1]).ConfigureAwait(false);
        return exit;
    }

    private static int Refuse(ServeOptions options)
    {
        options.Error.WriteLine(Breaker.Line);
        options.Error.Flush();
        return ExitCodes.NotNative;
    }

    private static async Task ForgetStartAsync(DgPaths paths, long startMs)
    {
        try
        {
            await BreakerStore.ForgetAsync(paths, startMs, CancellationToken.None).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
    }

    private static async Task<(int Exit, bool Counts)> StartCountedAsync(
        ServeOptions options,
        DgPaths paths,
        TimeZoneInfo zone,
        string wslMode,
        PrestartResult prestart,
        CancellationToken ct
    )
    {
        var time = TimeProvider.System;
        var logger = new DaemonLogger(paths.LogDir, time);
        IHttpHost? host = null;
        StoreInterpreter? store = null;
        CredentialsInterpreter? credentials = null;
        try
        {
            OwnerToken.Ensure(paths);
            var daemonId = DaemonId.Ensure(paths);
            var openedAt = (options.Time ?? TimeProvider.System).GetTimestamp();
            var (opened, exit) = await RetryKeychainAsync(
                    () => OpenStore(paths, options, logger),
                    static ex => ex is KeychainUnreachableException,
                    options,
                    openedAt,
                    ct
                )
                .ConfigureAwait(false);
            if (opened is null)
                return (exit, exit != ExitCodes.NotNative);
            store = opened.Interpreter;
            try
            {
                credentials = await RetryKeychainAsync(
                        () => CredentialsBootstrap.Open(paths, opened.Meta, options.Store ?? new StoreSeams(options.Env)).Interpreter,
                        static ex => ex is KeychainUnreachableException or DekUnavailableException { KeychainUnreachable: true },
                        options,
                        openedAt,
                        ct
                    )
                    .ConfigureAwait(false);
            }
            catch (DekUnavailableException ex)
            {
                return (Report(options, ExitCodeOf(ex), ex.Message), false);
            }
            store.RecoverClaims();
            var instanceId = Guid.NewGuid().ToString("D");
            var candidates = PortCandidates.For(options.Env);
            host = options.Host ?? new SocketHost(logger);
            if (await BindAsync(host, candidates, paths.PidPath, logger, time, ct).ConfigureAwait(false) is not { } port)
                return (0, false);
            foreach (var warning in prestart.Warnings)
                options.Error.WriteLine(warning);
            options.Error.Flush();
            var identity = new DaemonIdentity(instanceId, daemonId, port, wslMode)
            {
                KeySource = opened.Meta.KeySource,
                UserVersion = opened.UserVersion,
                Home = Env(options.Env, "DG_HOME") is null ? null : paths.LegacyHome,
                StateDir = paths.StateDir,
            };
            return (await ServeAsync(options, host, paths, logger, identity, store, credentials, zone, ct).ConfigureAwait(false), true);
        }
        catch (KeychainUnreachableException ex)
        {
            return (Report(options, ExitCodeOf(ex), ex.Message), false);
        }
        finally
        {
            credentials?.Dispose();
            store?.Dispose();
            if (host is not null)
                await host.DisposeAsync().ConfigureAwait(false);
            await logger.FlushAsync().ConfigureAwait(false);
        }
    }

    private static readonly TimeSpan[] DefaultKeychainRetryDelays =
    [
        TimeSpan.FromSeconds(1),
        TimeSpan.FromSeconds(2),
        TimeSpan.FromSeconds(4),
    ];

    private static readonly TimeSpan KeychainRetryBudget = TimeSpan.FromSeconds(10);

    private static async Task<T> RetryKeychainAsync<T>(
        Func<T> open,
        Func<Exception, bool> isUnreachable,
        ServeOptions options,
        long startedAt,
        CancellationToken ct
    )
    {
        var time = options.Time ?? TimeProvider.System;
        var delays = options.KeychainRetryDelays ?? DefaultKeychainRetryDelays;
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                return open();
            }
            catch (Exception ex)
                when (attempt < delays.Count
                    && isUnreachable(ex)
                    && time.GetElapsedTime(startedAt) + delays[attempt] <= KeychainRetryBudget
                )
            {
                await Task.Delay(delays[attempt], time, ct).ConfigureAwait(false);
            }
        }
    }

    private static (StoreOpened? Opened, int Exit) OpenStore(DgPaths paths, ServeOptions options, DaemonLogger logger)
    {
        AStoreOpenOutcome outcome;
        try
        {
            outcome = StoreBootstrap.Open(paths, options.Store ?? new StoreSeams(options.Env));
        }
        catch (Exception ex) when (ex is DllNotFoundException or TypeInitializationException)
        {
            return (null, ExitCodes.NotNative);
        }
        switch (outcome)
        {
            case StoreOpened opened:
                foreach (var warning in opened.Warnings)
                    logger.Warn(warning);
                return (opened, 0);
            case StoreBlocked blocked:
                options.Error.WriteLine(Redaction.Text(blocked.Text));
                options.Error.Flush();
                return (null, DaemonExitCodes.GeneralFailure);
            case StoreNeedsBunMigration stale:
                options.Error.WriteLine(
                    string.Create(
                        CultureInfo.InvariantCulture,
                        $"dg daemon: daemon.db is at schema version {stale.UserVersion} after the one-shot; this binary needs {DaemonDb.SchemaVersion}"
                    )
                );
                options.Error.Flush();
                return (null, DaemonExitCodes.GeneralFailure);
            default:
                throw new UnreachableException();
        }
    }

    private static string? Env(IReadOnlyDictionary<string, string?> env, string name) =>
        env.TryGetValue(name, out var value) && !string.IsNullOrEmpty(value) ? value : null;

    private static async Task<int?> BindAsync(
        IHttpHost host,
        IReadOnlyList<int> candidates,
        string pidPath,
        DaemonLogger logger,
        TimeProvider time,
        CancellationToken ct
    )
    {
        string? lastError = null;
        foreach (var candidate in candidates)
        {
            try
            {
                host.Bind(candidate);
                return candidate;
            }
            catch (Exception ex) when (ex is not OperationCanceledException and not OutOfMemoryException)
            {
                lastError = BindFailure(ex, candidate);
            }
            if (await BindRival.AwaitAsync(pidPath, time, ct).ConfigureAwait(false) is { } rival)
            {
                logger.Warn(
                    $"port {candidate} bind conflict: deferring to daemon instance {rival.InstanceId} already live on {rival.Port}"
                );
                return null;
            }
        }
        throw new DaemonCliException(
            $"no available port in the configured range ({lastError})",
            DaemonExitCodes.NoPortAvailable
        );
    }

    private static string BindFailure(Exception failure, int port) =>
        failure is SocketException { SocketErrorCode: SocketError.AddressAlreadyInUse }
            ? $"Error: Failed to start server. Is port {port} in use?"
            : $"{failure.GetType().Name}: {failure.Message}";

    private static async Task<int> ServeAsync(
        ServeOptions options,
        IHttpHost host,
        DgPaths paths,
        DaemonLogger logger,
        DaemonIdentity identity,
        StoreInterpreter store,
        CredentialsInterpreter credentials,
        TimeZoneInfo zone,
        CancellationToken ct
    )
    {
        var time = TimeProvider.System;
        var jobs = new JobInterpreter(
            new JobInterpreterSeams
            {
                Paths = paths,
                Environment = options.Env,
                LoadConfig = () => ConfigStore.ReadTolerant(paths.DaemonConfigPath),
                DaemonUrl = () => string.Create(CultureInfo.InvariantCulture, $"http://127.0.0.1:{identity.Port}"),
                ReadCredential = credentials.ReadValue,
                Zone = zone,
                Time = time,
                Warn = logger.Warn,
            }
        );
        var control = new ServeControl();
        var bridge = new HttpBridge();
        var sends = new SendFrameInterpreter();
        var interpreters = InterpreterRegistry.Create(
            new InterpreterContext(time, logger, paths.PidPath, paths.SessionsDir, bridge, sends, control, store)
            {
                ActiveDaemonPath = ActiveDaemonPathFor(options),
                ConfigPath = paths.DaemonConfigPath,
                ExecutablePath = ProcessEnvironment.Get(options.Env, "PATH"),
                Credentials = credentials,
                Jobs = jobs,
                Settings = ConfigLocation.Of(paths, DgPathSeams.Current(options.Env)),
                AssetsDir = paths.AssetsDir,
                OwnsAssetRoot = PidFile.Read(paths.PidPath) is not { } prior || prior.Port == identity.Port,
            }
        );
        var initial = DaemonState.Start(identity) with
        {
            Sessions = SessionsState.Empty with { Config = SessionConfig.FromEnv(options.Env) },
            Jobs = JobsState.Empty with
            {
                Zone = zone,
                TickMs = TickMsOf(options.Env),
                LogDir = paths.LogDir,
                GrantsDir = paths.GrantsDir,
            },
        };
        var runtime = new DaemonRuntime(initial, RootReducer.Reduce, interpreters, time, logger, new FactSources(paths));
        bridge.Attach(runtime);
        bridge.AttachSockets(sends, identity.Port);
        try
        {
            using var hostStop = new CancellationTokenSource();
            control.Attach(runtime, hostStop);
            var startup = new StartupGate(runtime);
            using var signals = (options.Signals ?? new PosixShutdownSignals()).Subscribe(startup.Request);
            using var cancel = ct.Register(() => startup.Request("cancel"));
            using var heapProbe = HeapProbe.Install(options.Env);
            var handle = new DaemonHandle(
                Environment.ProcessId,
                identity.Port,
                identity.InstanceId,
                new DaemonVersions(DaemonBuild.PackageVersion, ChatFormat.ProtocolVersion)
            );
            PidFile.Write(paths.PidPath, handle);
            NoteRun(options, paths, logger);
            DaemonStartFailure.Clear(paths);
            await ClearBreakerAsync(paths, logger).ConfigureAwait(false);
            runtime.Post(store.Run(new LoadSessions(), runtime) ?? throw new InvalidOperationException("the session load gave no result"));
            startup.Open();
            var running = runtime.RunAsync(CancellationToken.None);
            var serving = ObserveHostAsync(host, bridge, hostStop, runtime, control, logger);
            await running.ConfigureAwait(false);
            await WaitForHostAsync(serving, logger).ConfigureAwait(false);
            return control.ExitCode;
        }
        finally
        {
            foreach (var interpreter in interpreters)
                (interpreter as IDisposable)?.Dispose();
        }
    }

    private static void NoteRun(ServeOptions options, DgPaths paths, DaemonLogger logger)
    {
        try
        {
            if (RunMark.Write(paths.DaemonDir, Environment.ProcessId) && options.CoreRunner is { } runner)
                _ = Task.Run(() => runner.Run(["daemon", RunMark.NoticeCommand]));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            logger.Warn($"{ex.Message}; a crash notice was not shown");
        }
    }

    private static async Task ClearBreakerAsync(DgPaths paths, DaemonLogger logger)
    {
        try
        {
            await BreakerStore.ClearAsync(paths, DaemonBuild.PackageVersion, CancellationToken.None).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            logger.Warn($"could not clear {BreakerStore.FileName}: {ex.Message}");
        }
    }

    private static long TickMsOf(IReadOnlyDictionary<string, string?> env)
    {
        if (!env.TryGetValue("DG_JOB_TICK_MS", out var raw) || raw is null)
            return JobKeys.DefaultTickMs;
        var parsed = Dg.Core.Json.JsNumberParser.Parse(raw);
        return double.IsFinite(parsed) ? (long)Math.Clamp(Math.Truncate(parsed), 1, int.MaxValue) : JobKeys.DefaultTickMs;
    }

    private static string? ActiveDaemonPathFor(ServeOptions options) =>
        Env(options.Env, "DG_PATH_FENCE") is not null
            ? null
            : options.ActiveDaemonPath ?? ActiveDaemonFile.PathFor(DgPathSeams.Current(options.Env));

    private static async Task ObserveHostAsync(
        IHttpHost host,
        HttpBridge bridge,
        CancellationTokenSource hostStop,
        DaemonRuntime runtime,
        ServeControl control,
        DaemonLogger logger
    )
    {
        string? failure = null;
        try
        {
            await host.ServeAsync(bridge, hostStop.Token).ConfigureAwait(false);
            if (!hostStop.IsCancellationRequested)
                failure = "the HTTP host stopped before shutdown";
        }
        catch (OperationCanceledException) when (hostStop.IsCancellationRequested) { }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            failure = $"the HTTP host failed: {ex.Message.ReplaceLineEndings(" ")}";
        }
        if (failure is null)
            return;
        logger.Error(failure);
        if (hostStop.IsCancellationRequested)
            return;
        control.Fail(DaemonExitCodes.GeneralFailure);
        runtime.Post(new ShutdownRequested(ShutdownRequested.HostFailed));
    }

    private static async Task WaitForHostAsync(Task serving, DaemonLogger logger)
    {
        try
        {
            await serving.WaitAsync(HostStopBudget).ConfigureAwait(false);
        }
        catch (TimeoutException)
        {
            logger.Warn("the HTTP host did not stop in time");
        }
    }
}

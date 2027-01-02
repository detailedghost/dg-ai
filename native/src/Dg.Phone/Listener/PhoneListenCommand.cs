using System.Runtime.InteropServices;
using Dg.Core.Abstractions;
using Dg.Core.Output;
using Dg.Core.Paths;
using Dg.Phone.Cli;
using Dg.Phone.Discovery;
using Dg.Phone.Hook;
using Dg.Phone.Keys;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Vault;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Listener;

public sealed class PhoneListenCommand : IPhoneVerb
{
    private const string DebugSection = "dg-phone";

    public async ValueTask<int> RunAsync(PhoneRun run, CancellationToken ct)
    {
        if (run.Parsed.Options.ContainsKey("session") || run.Parsed.RawArgs.Count < 2 || ListenArgs.Parse(run.Parsed.RawArgs.ToArray().AsSpan(2)) is not { } parsed)
            return ExitCodes.NotNative;
        var env = run.Home.Env;
        if (parsed.DgHome is { } home)
        {
            env = ProcessEnvironment.With(env, "DG_HOME", home);
            Environment.SetEnvironmentVariable("DG_HOME", home);
        }
        var resolved = DgPaths.Resolve(DgPathSeams.Current(env));
        if (!resolved.IsOk)
            return ExitCodes.NotNative;
        var paths = resolved.Value!;
        if (AnotherListenerLive(paths))
            return ExitCodes.NotNative;
        var opened = OpenDb(paths);
        if (opened is null)
            return ExitCodes.NotNative;
        using var db = opened;
        if (!Eligible(db, paths))
            return ExitCodes.NotNative;
        var keys = new KeyStore(db, new GrantCredentialStore(paths));
        if (!await NumberKeyReadableAsync(keys, ct))
            return ExitCodes.NotNative;
        var seams = DgPathSeams.Current(env);
        var session = new SessionCredentialClient(paths, env);
        var vault = new SessionKeyVault(session);
        var ensurer = new KeyEnsurer(
            db,
            keys,
            vault,
            paths.PhoneRoot,
            static line => OutputWriter.Err.WriteLine(line)
        );
        Action<string>? debug = NodeDebug.Enabled(env.GetValueOrDefault("NODE_DEBUG"), DebugSection)
            ? static line =>
                OutputWriter.Err.WriteLine(NodeDebug.Line(DebugSection, Environment.ProcessId, line))
            : null;
        var options = new ListenerOptions
        {
            Paths = paths,
            Db = db,
            Keys = keys,
            Time = TimeProvider.System,
            Pid = Environment.ProcessId,
            Version = run.Version,
            CreatePool = static () => new RelayPool(TimeProvider.System),
            Hook = parsed.Hook,
            VaultGrant = new GrantCredentialStore(paths, null, VaultNames.GrantPrefix),
            VaultSession = session,
            ConfirmEnv = env.GetValueOrDefault(PublishConfirm.EnvName),
            Discovery = new AgentDiscovery(
                new AgentDiscoveryOptions
                {
                    Env = env,
                    Home = seams.HomeDir,
                    SessionsDir = paths.SessionsDir,
                    DaemonDb = paths.DbPath,
                    Cwd = Directory.GetCurrentDirectory(),
                    Time = TimeProvider.System,
                    Log = debug,
                }
            ),
            EnsureKey = async (id, token) => await ensurer.EnsureAsync(id, token),
            EnsureNumberKey = ensurer.EnsureAsync,
            RetireKeys = new KeyRetirer(db, keys, vault, paths.PhoneRoot).RetireAsync,
            Debug = debug,
        };
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        using var signals = new Signals(stop);
        try
        {
            await new ListenerRunner(options).RunAsync(stop.Token);
            return 0;
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            OutputWriter.Err.WriteLine($"phone: {e.Message}");
            return 1;
        }
    }

    private static async ValueTask<bool> NumberKeyReadableAsync(IKeySource keys, CancellationToken ct)
    {
        try
        {
            return await keys.LoadNumberKeyAsync(ct) is not null;
        }
        catch (Exception e) when (e is not (OperationCanceledException or OutOfMemoryException))
        {
            return false;
        }
    }

    internal static PhoneDb? OpenDb(DgPaths paths)
    {
        try
        {
            return PhoneDb.Open(paths, TimeProvider.System) is Opened opened ? opened.Db : null;
        }
        catch (Exception e)
            when (e is DllNotFoundException
                    or TypeInitializationException
                    or SqliteException
                    or IOException
                    or UnauthorizedAccessException
                    or InvalidOperationException
            )
        {
            return null;
        }
    }

    private static bool AnotherListenerLive(DgPaths paths) =>
        PidFile.LivePid(paths) is { } running && running != Environment.ProcessId;

    internal static bool Eligible(PhoneDb db, DgPaths paths)
    {
        if (AnotherListenerLive(paths))
            return false;
        try
        {
            return db.GetJson("number_key") is not null
                && PhoneStore.NumberKeyId(db) is { } id
                && db.GetKey(id) is { } row
                && (row.Nsec is not null || row.InStore == 1);
        }
        catch (System.Text.Json.JsonException)
        {
            return false;
        }
    }

    private sealed class Signals : IDisposable
    {
        private readonly List<PosixSignalRegistration> _registrations;

        public Signals(CancellationTokenSource stop)
        {
            _registrations =
            [
                PosixSignalRegistration.Create(PosixSignal.SIGTERM, context => Cancel(context, stop)),
                PosixSignalRegistration.Create(PosixSignal.SIGINT, context => Cancel(context, stop)),
            ];
            try
            {
                _registrations.Add(
                    PosixSignalRegistration.Create(
                        PosixSignal.SIGHUP,
                        static context => context.Cancel = true
                    )
                );
            }
            catch (PlatformNotSupportedException) { }
        }

        public void Dispose()
        {
            foreach (var registration in _registrations)
                registration.Dispose();
        }

        private static void Cancel(PosixSignalContext context, CancellationTokenSource stop)
        {
            context.Cancel = true;
            stop.Cancel();
        }
    }
}

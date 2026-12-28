using System.Collections.Concurrent;
using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Core.Process;
using Dg.Core.Redact;
using Dg.Daemon.Dispatch;
using Dg.Daemon.Runtime;
using Dg.Daemon.Services;
using Dg.Daemon.State;

namespace Dg.Daemon.Jobs;

/// <summary>What the job interpreter reads from the daemon process.</summary>
public sealed record JobInterpreterSeams
{
    public required DgPaths Paths { get; init; }

    public required IReadOnlyDictionary<string, string?> Environment { get; init; }

    public required Func<JsValue> LoadConfig { get; init; }

    public required Func<string> DaemonUrl { get; init; }

    public required Func<string, string?> ReadCredential { get; init; }

    public TimeZoneInfo Zone { get; init; } = TimeZoneInfo.Utc;

    public TimeProvider Time { get; init; } = TimeProvider.System;

    /// <summary>Writes a warning line to the daemon log.</summary>
    public Action<string> Warn { get; init; } = static _ => { };
}

/// <summary>Owns the process, the pipes and the log file of each job and service child; launcher.ts and the supervisor run loop.</summary>
public sealed class JobInterpreter(JobInterpreterSeams seams) : IEffectInterpreter, IDisposable
{
    private const int ChunkBytes = 16 * 1024;
    private const long MaxGrantTokenBytes = 64 * 1024;
    private static readonly UTF8Encoding Utf8 = new(false);

    private readonly ConcurrentDictionary<string, Running> _running = new(StringComparer.Ordinal);
    private readonly Dictionary<string, PendingStart> _pending = new(StringComparer.Ordinal);
    private readonly Lock _gate = new();
    private bool _disposed;

    public bool Handles(IDaemonEffect effect) =>
        effect is StartJobChild or ResolveRefreshSource or FetchRefreshSecret or CheckJobCredentials
        || effect is KillChild kill && kill.Key.StartsWith(JobKeys.ChildPrefix, StringComparison.Ordinal);

    public bool TryPidOf(string key, out int pid)
    {
        pid = _running.TryGetValue(key, out var running) ? running.Process.Pid : 0;
        return pid > 0;
    }

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        ArgumentNullException.ThrowIfNull(poster);
        return effect switch
        {
            StartJobChild start => Begin(start, poster),
            KillChild kill => Kill(kill),
            ResolveRefreshSource resolve => Resolve(resolve),
            FetchRefreshSecret fetch => Fetch(fetch, poster),
            CheckJobCredentials check => new JobCredentialsChecked(check.RequestId, check.Job, BoundError(check.Job)),
            _ => throw new InvalidOperationException($"the job interpreter does not run {effect.GetType().Name}"),
        };
    }

    public void Dispose()
    {
        lock (_gate)
            _disposed = true;
        foreach (var running in _running.Values)
        {
            try
            {
                ProcessLauncher.KillTree(running.Process.Pid, TimeSpan.Zero);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException) { }
        }
    }

    private SourcePaths Sources => new(seams.Paths.JobsDir, seams.Paths.JobSourcesPath);

    private JobLaunchInputs Inputs() =>
        new()
        {
            DaemonEnvironment = seams.Environment,
            DaemonUrl = seams.DaemonUrl(),
            GrantsDir = seams.Paths.GrantsDir,
            JobStateRoot = seams.Paths.JobStateRoot,
            ReadCredential = seams.ReadCredential,
        };

    private JobEntry? EntryOf(string label, out string? error)
    {
        error = null;
        var parsed = JobTable.Find(JobConfig.ParseJobs(seams.LoadConfig(), seams.Time.GetUtcNow(), seams.Zone), label);
        switch (parsed)
        {
            case AParsedJob { Entry: var entry }:
                return entry;
            case RejectedJob rejected:
                error = rejected.Error;
                return null;
            default:
                error = $"no job named \"{label}\"";
                return null;
        }
    }

    private (JobEntry? Entry, IDaemonMessage? Refusal) Checked(StartJobChild start)
    {
        try
        {
            if (EntryOf(start.Label, out var missing) is not { } entry)
                return (null, Refused(start, missing!, ServiceFailKind.Invalid));
            if (start.Service && start.Preflight)
            {
                if (ServicePidFile.Stale(seams.Paths.DaemonDir, entry.Name) is { } stale)
                    return (null, Refused(start, stale, ServiceFailKind.Conflict));
                if (Preflight(entry) is { } problem)
                    return (null, Refused(start, problem, ServiceFailKind.Invalid));
            }
            return (entry, null);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return (null, Refused(start, ErrorText.Describe(ex), ServiceFailKind.Invalid));
        }
    }

    /// <summary>The start answers by posting, because the pin check runs git and must not hold the runtime thread.</summary>
    private IDaemonMessage? Begin(StartJobChild start, IMessagePoster poster)
    {
        var (checkedEntry, refusal) = Checked(start);
        if (checkedEntry is not { } entry)
        {
            poster.Post(refusal!);
            return null;
        }
        var prepared = Prepare(entry);
        lock (_gate)
            _pending[start.Key] = new PendingStart();
        _ = Task.Run(() => Launch(start, entry, prepared, poster));
        return null;
    }

    private Prepared Prepare(JobEntry entry)
    {
        try
        {
            var env = JobLauncher.BuildEnvironment(entry, Inputs());
            string[] scrubbed = GrantToken(entry) is { } token ? [.. env.BoundValues, token] : [.. env.BoundValues];
            foreach (var value in scrubbed)
                SecretRegistry.Default.Note(value);
            foreach (var warning in env.Warnings)
                seams.Warn(warning);
            return new Prepared(env, scrubbed, env.Error);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return new Prepared(null, [], ErrorText.Describe(ex));
        }
    }

    private sealed record Prepared(JobEnvironmentResult? Env, string[] Scrubbed, string? Failure);

    private void Launch(StartJobChild start, JobEntry entry, Prepared prepared, IMessagePoster poster)
    {
        IDaemonMessage? refusal;
        try
        {
            refusal = Spawn(start, entry, prepared, poster);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            refusal = Refused(start, ErrorText.Describe(ex), ServiceFailKind.Invalid);
        }
        finally
        {
            lock (_gate)
                _pending.Remove(start.Key);
        }
        if (refusal is not null)
            poster.Post(refusal);
    }

    private IDaemonMessage? Spawn(StartJobChild start, JobEntry entry, Prepared prepared, IMessagePoster poster)
    {
        var argv0 = entry.Argv.Length > 0 ? entry.Argv[0] : "";
        string? failure;
        ChildProcess? child = null;
        var scrubbed = prepared.Scrubbed;
        string? program = null;
        try
        {
            PinCheck.AssertJobPinned(entry.Name, Sources, seams.Environment);
            failure = prepared.Failure;
            if (prepared.Env is { IsOk: true } env)
            {
                var childEnv = new Dictionary<string, string?>(ProcessEnvironment.Comparer);
                foreach (var (key, value) in env.Variables)
                    childEnv[key] = value;
                var request = new ProcessStart(argv0, entry.Argv.Length > 1 ? [.. entry.Argv[1..]] : []) { Cwd = entry.Cwd, Environment = childEnv };
                program = ChildInterpreter.Resolve(request);
                child = ProcessLauncher.StartGroup(request with { Program = program, Stdin = StdinMode.Null, Stdout = OutputMode.Pipe, Stderr = OutputMode.Pipe });
            }
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            failure = ErrorText.Describe(ex);
        }
        if (child is null)
            return start.Service
                ? new ServiceStartFailed(start.Label, start.RunId, failure ?? "failed to start") { AfterPreflight = true }
                : new JobRunFinished(start.Label, start.RunId, "", 1, false, false) { FailureReason = $"failed to start \"{argv0}\": {failure}" };
        LogSink? log = null;
        try
        {
            log = LogSink.Open(seams.Paths.LogDir, entry.Name, scrubbed);
            if (start.Service)
                ServicePidFile.Write(seams.Paths.DaemonDir, entry.Name, child.Pid);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            log?.Dispose();
            ProcessLauncher.KillTree(child.Pid, TimeSpan.Zero);
            child.Stdout.Dispose();
            child.Stderr.Dispose();
            child.Dispose();
            var reason = ErrorText.Describe(ex);
            return start.Service
                ? new ServiceStartFailed(start.Label, start.RunId, reason) { AfterPreflight = true }
                : new JobRunFinished(start.Label, start.RunId, "", 1, false, false) { FailureReason = $"failed to start \"{argv0}\": {reason}" };
        }
        var running = new Running(start, child, log, entry.Feed && !start.Service, (int)Math.Min(entry.StopTimeoutMs, int.MaxValue));
        lock (_gate)
        {
            _pending.Remove(start.Key, out var pending);
            _running[start.Key] = running;
            if (_disposed || pending is { Killed: true })
            {
                running.Killed = true;
                running.Termination = SweepAsync(child.Pid, _disposed ? 0 : pending!.GraceMs);
            }
        }
        poster.Post(new JobChildStarted(start.Key, child.Pid));
        _ = Task.Run(() => WatchAsync(running, poster));
        return null;
    }

    private string? GrantToken(JobEntry entry)
    {
        if (entry.Grant is not { Length: > 0 } grant)
            return null;
        try
        {
            if (RegularFileRead.TryRead(GrantTokenFile.PathOf(seams.Paths.GrantsDir, grant), MaxGrantTokenBytes, out var bytes) != FileReadOutcome.Read)
                return null;
            var token = Utf8.GetString(bytes).Trim();
            return token.Length > 0 ? token : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private string? BoundError(JobEntry job)
    {
        var bound = JobLauncher.ReadBoundCredentials(job, seams.ReadCredential);
        if (!bound.IsOk)
            return bound.Error;
        foreach (var value in bound.Value.Values)
            SecretRegistry.Default.Note(value);
        return null;
    }

    private static IDaemonMessage Refused(StartJobChild start, string reason, ServiceFailKind kind) =>
        start.Service
            ? new ServiceStartFailed(start.Label, start.RunId, reason) { Kind = kind }
            : new JobRunFinished(start.Label, start.RunId, "", 1, false, false) { FailureReason = reason };

    /// <summary>preflight of supervisor.ts: cwd, env file, grant token file, bound credentials, state folder and argv[0].</summary>
    private string? Preflight(JobEntry entry)
    {
        if (!Directory.Exists(entry.Cwd))
            return File.Exists(entry.Cwd) ? $"cwd is not a directory: {entry.Cwd}" : $"cwd does not exist: {entry.Cwd}";
        if (entry.EnvFile is { Length: > 0 } envFile && EnvFile.Load(envFile) is { IsOk: false } loaded)
            return loaded.Error;
        if (entry.Grant is { Length: > 0 } grant)
        {
            var tokenPath = GrantTokenFile.PathOf(seams.Paths.GrantsDir, grant);
            if (!File.Exists(tokenPath))
                return $"grant token file not found: {tokenPath} — create it with dg credentials grant {grant}";
        }
        if (JobLauncher.ReadBoundCredentials(entry, seams.ReadCredential) is { IsOk: false } bound)
            return bound.Error;
        var stateDir = JobNames.JobStateDir(seams.Paths.JobStateRoot, entry.Name);
        try
        {
            EnsureRealPrivateDir(stateDir);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return $"cannot create the state folder {stateDir}: {ErrorText.Describe(ex)}";
        }
        var argv0 = entry.Argv.Length > 0 ? entry.Argv[0] : null;
        if (string.IsNullOrEmpty(argv0))
            return "has no executable in argv[0]";
        return ExecutableCheck.Lookup(argv0, ProcessEnvironment.Get(seams.Environment, "PATH")).ResolvedPath is null
            ? $"executable \"{argv0}\" does not resolve on PATH"
            : null;
    }

    /// <summary>ensureRealPrivateDir of supervisor.ts, with the Node error texts.</summary>
    private static void EnsureRealPrivateDir(string path)
    {
        var parent = Path.GetDirectoryName(path);
        if (parent is not null && !Directory.Exists(parent))
        {
            if (File.Exists(parent) || new FileInfo(parent).LinkTarget is not null)
                throw new IOException($"ENOTDIR: not a directory, mkdir '{path}'");
            for (var ancestor = Path.GetDirectoryName(parent); ancestor is not null; ancestor = Path.GetDirectoryName(ancestor))
            {
                if (File.Exists(ancestor))
                    throw new IOException($"ENOTDIR: not a directory, mkdir '{path}'");
                if (Directory.Exists(ancestor))
                    break;
            }
            Dg.Core.Files.PrivateFile.EnsureDirectory(parent);
        }
        var info = new FileInfo(path);
        if (info.LinkTarget is not null)
            throw new IOException("it is a symbolic link");
        if (info.Exists)
            throw new IOException("it is not a folder");
        Dg.Core.Files.PrivateFile.EnsureDirectory(path);
    }

    private IDaemonMessage? Kill(KillChild kill)
    {
        lock (_gate)
        {
            if (_running.TryGetValue(kill.Key, out var running))
            {
                if (!running.Killed)
                {
                    running.Killed = true;
                    running.Termination = SweepAsync(running.Process.Pid, kill.GraceMs);
                }
            }
            else if (_pending.TryGetValue(kill.Key, out var pending))
            {
                pending.Killed = true;
                pending.GraceMs = kill.GraceMs;
            }
        }
        return null;
    }

    private static void Signal(int pid, TimeSpan grace) =>
        _ = Task.Run(() =>
        {
            try
            {
                ProcessLauncher.KillTree(pid, grace);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException) { }
        });

    private async Task WatchAsync(Running running, IMessagePoster poster)
    {
        var child = running.Process;
        var start = running.Start;
        var exitCode = 1;
        string? readError = null;
        var stdout = running.Feed ? CollectAsync(running) : PumpAsync(running, child.Stdout);
        var stderr = PumpAsync(running, child.Stderr);
        try
        {
            exitCode = await child.WaitForExitAsync(CancellationToken.None).ConfigureAwait(false);
            await Task.WhenAny(Task.WhenAll(stdout, stderr), Task.Delay(Supervisor.StdoutDrainGraceMs)).ConfigureAwait(false);
            if (stdout.IsFaulted)
                readError = stdout.Exception?.InnerException?.Message;
        }
        finally
        {
            running.Closed = true;
            child.Stdout.Dispose();
            child.Stderr.Dispose();
            if (start.Service && !OperatingSystem.IsWindows() && !running.Killed)
                running.Termination = SweepAsync(child.Pid, running.StopTimeoutMs);
            await running.Termination.ConfigureAwait(false);
            if (running.CapKill is { } capKill)
                await capKill.ConfigureAwait(false);
            _running.TryRemove(start.Key, out _);
            running.Log.Dispose();
            if (start.Service)
                ServicePidFile.Remove(seams.Paths.DaemonDir, start.Label);
            child.Dispose();
        }
        if (start.Service)
        {
            poster.Post(new ChildExited(start.Key, exitCode));
            return;
        }
        var text = running.Output is { } output ? Utf8.GetString(output.GetBuffer(), 0, (int)output.Length) : "";
        poster.Post(
            new JobRunFinished(start.Label, start.RunId, text, exitCode > 128 ? 1 : exitCode, running.Killed && !running.Capped, running.Capped) { ReadError = readError }
        );
    }

    private static Task SweepAsync(int pid, int graceMs) =>
        Task.Run(() =>
        {
            try
            {
                ProcessLauncher.KillTree(pid, TimeSpan.FromMilliseconds(graceMs));
            }
            catch (Exception ex) when (ex is not OutOfMemoryException) { }
        });

    private static async Task CollectAsync(Running running)
    {
        var buffer = new byte[ChunkBytes];
        long received = 0;
        try
        {
            int read;
            while ((read = await running.Process.Stdout.ReadAsync(buffer).ConfigureAwait(false)) > 0)
            {
                if (running.Capped)
                    continue;
                received += read;
                if (received > DispatchLimits.MaxOutputBytes)
                {
                    running.Capped = true;
                    running.CapKill = SweepAsync(running.Process.Pid, DispatchLimits.KillGraceMs);
                    continue;
                }
                running.Output!.Write(buffer, 0, read);
            }
        }
        catch (Exception ex) when (running.Closed && ex is IOException or ObjectDisposedException) { }
    }

    private async Task PumpAsync(Running running, Stream source)
    {
        var bytes = new byte[ChunkBytes];
        var chars = new char[Utf8.GetMaxCharCount(ChunkBytes)];
        var decoder = Utf8.GetDecoder();
        var scrubber = running.Log.Scrubber();
        try
        {
            int read;
            while ((read = await source.ReadAsync(bytes).ConfigureAwait(false)) > 0)
            {
                if (Volatile.Read(ref running.LogFailed) != 0)
                    continue;
                var count = decoder.GetChars(bytes, 0, read, chars, 0, flush: false);
                WriteLog(running, scrubber.Push(new string(chars, 0, count)));
            }
        }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException) { }
        if (Volatile.Read(ref running.LogFailed) != 0)
            return;
        var tail = decoder.GetChars([], 0, 0, chars, 0, flush: true);
        WriteLog(running, scrubber.Push(new string(chars, 0, tail)) + scrubber.Flush());
    }

    private void WriteLog(Running running, string text)
    {
        try
        {
            running.Log.Write(text);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            if (Interlocked.Exchange(ref running.LogFailed, 1) == 0)
                seams.Warn($"job {running.Start.Label} could not write its log, so its output is dropped: {ex.Message}");
        }
    }

    private RefreshSourceResolved Resolve(ResolveRefreshSource resolve)
    {
        var job = resolve.Job;
        var source = job.Credentials.Contains(resolve.Rest) ? RecordedSource(job, resolve.Rest) : null;
        if (source is null)
            return new RefreshSourceResolved(resolve.RequestId, resolve.Name, job, RefreshSourceKind.NoSource);
        return JobLauncher.BuildBase(job, seams.Environment, [], out _) is null
            ? new RefreshSourceResolved(resolve.RequestId, resolve.Name, job, RefreshSourceKind.EnvFailed)
            : new RefreshSourceResolved(resolve.RequestId, resolve.Name, job, RefreshSourceKind.Found) { Source = source };
    }

    private SecretSource? RecordedSource(JobEntry job, string rest)
    {
        var found = JobSources.FindRecordByJob(JobSources.ReadSourceRecords(Sources), job.Name);
        if (found is null || found.Source != job.Grant || found.Record.Marks.SetupDone is not { } done || !done.Contains(job.Name))
            return null;
        var credentials = found.Record switch
        {
            GitSourceRecord git => git.Credentials,
            PathSourceRecord path => path.Credentials,
            _ => null,
        };
        if (credentials is not { Kind: JsKind.Object })
            return null;
        JsValue? details = null;
        foreach (var (name, value) in credentials.Properties)
        {
            if (Wire.CredentialsFormat.JsLowerCase(name) == rest)
                details = value;
        }
        if (details is not { Kind: JsKind.Object } || !details.TryGetProperty("source", out var raw) || raw is not { Kind: JsKind.Object })
            return null;
        if (Text(raw, "type") != "aws-secretsmanager" || Text(raw, "secretId") is not { } secretId || Text(raw, "region") is not { } region)
            return null;
        if (raw.TryGetProperty("key", out var key) && key is not { Kind: JsKind.String })
            return null;
        if (raw.TryGetProperty("profile", out var profile) && profile is not { Kind: JsKind.String })
            return null;
        return new SecretSource { SecretId = secretId, Region = region, Key = key?.AsString(), Profile = profile?.AsString() };
    }

    private static string? Text(JsValue value, string key) =>
        value.TryGetProperty(key, out var found) && found is { Kind: JsKind.String } ? found.AsString() : null;

    private IDaemonMessage? Fetch(FetchRefreshSecret fetch, IMessagePoster poster)
    {
        var env = JobLauncher.BuildBase(fetch.Job, seams.Environment, [], out var error);
        var cwd = JobNames.JobStateDir(seams.Paths.JobStateRoot, fetch.Job.Name);
        _ = Task.Run(async () =>
        {
            SecretFetchResult result;
            try
            {
                if (env is null)
                    throw new IOException(error);
                Dg.Core.Files.PrivateFile.EnsureDirectory(cwd);
                var path = env.TryGetValue("PATH", out var raw) ? raw : "";
                var search = string.Join(Path.PathSeparator, Array.FindAll(path.Split(Path.PathSeparator), Path.IsPathRooted));
                result = await SecretSources
                    .FetchAsync(fetch.Source, env, cwd, TimeSpan.FromMilliseconds(SecretSources.FetchTimeoutMs), search, CancellationToken.None)
                    .ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                result = SecretFetchResult.Fail(SecretFetchKind.Failed, ErrorText.Describe(ex));
            }
            poster.Post(new RefreshFetched(fetch.RequestId, fetch.Name, fetch.Job.Name, fetch.Source.Key, result));
        });
        return null;
    }

    private sealed class PendingStart
    {
        public bool Killed;

        public int GraceMs;
    }

    private sealed class Running(StartJobChild start, ChildProcess process, LogSink log, bool feed, int stopTimeoutMs)
    {
        public StartJobChild Start { get; } = start;

        public ChildProcess Process { get; } = process;

        public LogSink Log { get; } = log;

        public bool Feed { get; } = feed;

        public int StopTimeoutMs { get; } = stopTimeoutMs;

        public MemoryStream? Output { get; } = feed ? new MemoryStream() : null;

        public volatile bool Killed;

        public volatile bool Capped;

        public volatile bool Closed;

        public int LogFailed;

        public Task Termination { get; set; } = Task.CompletedTask;

        public Task? CapKill { get; set; }
    }

    /// <summary>The service-&lt;name&gt;.log file: scrubbed text, rotated before a write would pass MAX_LOG_BYTES.</summary>
    private sealed class LogSink : IDisposable
    {
        private readonly Lock _gate = new();
        private readonly string _path;
        private readonly FileStream _stream;
        private readonly string[] _values;

        private LogSink(string path, FileStream stream, string[] values)
        {
            _path = path;
            _stream = stream;
            _values = values;
        }

        public static LogSink Open(string logDir, string name, IReadOnlyList<string> values)
        {
            Dg.Core.Files.PrivateFile.EnsureDirectory(logDir);
            var path = JobLauncher.LogFile(logDir, name);
            LogRotation.RotateIfLarge(path, Supervisor.MaxLogBytes);
            var options = new FileStreamOptions { Mode = FileMode.OpenOrCreate, Access = FileAccess.Write, Share = FileShare.ReadWrite | FileShare.Delete };
            if (!OperatingSystem.IsWindows())
                options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            var stream = new FileStream(path, options);
            try
            {
                stream.Seek(0, SeekOrigin.End);
                return new LogSink(path, stream, [.. values]);
            }
            catch
            {
                stream.Dispose();
                throw;
            }
        }

        public StreamScrubber Scrubber() => new(_values);

        public void Write(string text)
        {
            if (text.Length == 0)
                return;
            var bytes = Utf8.GetBytes(text);
            lock (_gate)
            {
                if (_stream.Length + bytes.Length > Supervisor.MaxLogBytes)
                {
                    _stream.Flush();
                    File.Copy(_path, _path + ".1", overwrite: true);
                    _stream.SetLength(0);
                    _stream.Position = 0;
                }
                var room = (int)Math.Min(bytes.Length, Supervisor.MaxLogBytes);
                _stream.Write(bytes, bytes.Length - room, room);
                _stream.Flush();
            }
        }

        public void Dispose()
        {
            lock (_gate)
                _stream.Dispose();
        }
    }
}

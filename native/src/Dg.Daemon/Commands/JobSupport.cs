using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Files;
using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Core.Process;
using Dg.Daemon.Config;
using Dg.Daemon.Errors;
using Dg.Daemon.Http;
using Dg.Daemon.Jobs;
using Dg.Daemon.Services;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Commands;

/// <summary>A non-2xx answer of the daemon to a job route.</summary>
public sealed class DaemonCallException(string message, int status) : Exception(message)
{
    public int Status { get; } = status;
}

/// <summary>Port of commands/job-support.ts.</summary>
public static class JobSupport
{
    public const string JobsPath = "/jobs";
    public const string NotMigrated = "the daemon config is not migrated — run dg daemon start, then run this command again";
    public const string NoDaemonText = "no live dg daemon — jobs run inside it, so start it with dg daemon start";
    public const string OlderDaemon = "this dg daemon is older than the CLI — run dg daemon restart";

    private const string MarkKey = "jobsVersion";
    private const double JobsVersion = 2;
    private static readonly TimeSpan MarkPoll = TimeSpan.FromMilliseconds(100);
    private static readonly TimeSpan LiveDaemonMarkWait = TimeSpan.FromMilliseconds(10_000);
    private static readonly TimeSpan StartedDaemonMarkWait = TimeSpan.FromMilliseconds(2_000);

    public static ValueTask<T> WithConfigLockAsync<T>(JobHost host, Func<ValueTask<T>> body, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        return InstallLock.WithAsync(Path.GetDirectoryName(host.Paths.DaemonConfigPath)!, body, null, ct);
    }

    public static T Guard<T>(Func<T> run)
    {
        ArgumentNullException.ThrowIfNull(run);
        try
        {
            return run();
        }
        catch (DaemonCliException)
        {
            throw;
        }
        catch (Exception failure) when (failure is not OutOfMemoryException)
        {
            throw new DaemonCliException(ErrorText.Describe(failure));
        }
    }

    public static void Guard(Action run)
    {
        ArgumentNullException.ThrowIfNull(run);
        Guard(() =>
        {
            run();
            return 0;
        });
    }

    public static JsValue ReadTable(JobHost host)
    {
        ArgumentNullException.ThrowIfNull(host);
        return Guard(() => ConfigStore.ReadStrict(host.Paths.DaemonConfigPath));
    }

    public static void WriteEntry(JobHost host, string name, JsValue? entry)
    {
        ArgumentNullException.ThrowIfNull(host);
        Guard(() => ConfigStore.WriteJobEntry(host.Paths.DaemonConfigPath, name, entry));
    }

    public static bool IsMigrated(JsValue config)
    {
        ArgumentNullException.ThrowIfNull(config);
        return config.TryGetProperty(MarkKey, out var mark) && mark!.Kind == JsKind.Number && mark.AsNumber() >= JobsVersion;
    }

    public static void RequireMigrated(JsValue config)
    {
        if (!IsMigrated(config))
            throw new DaemonCliException(NotMigrated);
    }

    /// <summary>Runs before the config lock: the daemon needs that lock to write the mark.</summary>
    public static async Task EnsureMigratedAsync(JobHost host, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        if (IsMigrated(ReadTable(host)))
            return;
        if (await FindLiveAsync(host, ct).ConfigureAwait(false) is { } live)
        {
            if (await WaitForMarkAsync(host, LiveDaemonMarkWait, ct).ConfigureAwait(false))
                return;
            throw MarkMissing(live);
        }
        StartOutcome started;
        try
        {
            started = await StartVerb.StartAsync(host.Lifecycle, ct).ConfigureAwait(false);
        }
        catch (Exception failure) when (failure is not OutOfMemoryException and not OperationCanceledException)
        {
            throw new DaemonCliException($"{NotMigrated} ({ErrorText.Describe(failure)})");
        }
        if (!await WaitForMarkAsync(host, StartedDaemonMarkWait, ct).ConfigureAwait(false))
            throw MarkMissing(started.Handle);
    }

    private static async Task<bool> WaitForMarkAsync(JobHost host, TimeSpan wait, CancellationToken ct)
    {
        var deadline = host.Now + wait;
        while (true)
        {
            if (IsMigrated(ReadTable(host)))
                return true;
            if (host.Now >= deadline)
                return false;
            await host.Delay(MarkPoll, ct).ConfigureAwait(false);
        }
    }

    private static DaemonCliException MarkMissing(DaemonHandle handle)
    {
        var pid = JsNumberText.Of(handle.Pid);
        return handle.Versions.Package == DaemonBuild.PackageVersion
            ? new DaemonCliException($"the daemon config is not migrated — the dg daemon (pid {pid}) did not write the mark; see the daemon log")
            : new DaemonCliException(
                $"the daemon config is not migrated — a dg daemon from before this release runs (pid {pid}); run dg daemon restart, then run this command again"
            );
    }

    public static async Task<DaemonHandle?> FindLiveAsync(JobHost host, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        var handle = PidFile.Read(host.Paths.PidPath);
        return handle is not null && await DaemonLiveness.IsLiveAsync(handle, host.Loopback, ct).ConfigureAwait(false) ? handle : null;
    }

    public static async Task<JsValue> CallDaemonAsync(JobHost host, string path, string method, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        var handle = await FindLiveAsync(host, ct).ConfigureAwait(false) ?? throw new DaemonCliException(NoDaemonText);
        var port = (int)handle.Port;
        IReadOnlyList<KeyValuePair<string, string>> headers = OwnerToken.Read(host.Paths) is { } owner ? [new(CliWire.OwnerTokenHeader, owner)] : [];
        var answer = await host
            .Loopback.SendAsync(port, method, path, DaemonStartup.LoopbackHostHeader(port), headers, Timeout.InfiniteTimeSpan, ct)
            .ConfigureAwait(false);
        if (answer.Status is < 200 or > 299)
            throw new DaemonCallException(JsWhiteSpace.Trim(Encoding.UTF8.GetString(answer.Body.Span)), answer.Status);
        return JsJson.TryParse(answer.Body.Span, out var body)
            ? body!
            : throw new DaemonCliException($"the daemon answered {path} with a body that is not JSON");
    }

    /// <summary>A 404 whose body does not name a job means the daemon has no such route.</summary>
    public static async Task<JsValue> CallJobRouteAsync(JobHost host, string path, string method, CancellationToken ct)
    {
        try
        {
            return await CallDaemonAsync(host, path, method, ct).ConfigureAwait(false);
        }
        catch (DaemonCallException failure) when (failure.Status == 404 && !failure.Message.Contains("no job named", StringComparison.Ordinal))
        {
            throw new DaemonCliException(OlderDaemon);
        }
    }

    public static string JobPath(string name, string verb) => $"{JobsPath}/{Uri.EscapeDataString(name)}/{verb}";

    public static async Task<IReadOnlyList<JsValue>?> LiveJobRowsAsync(JobHost host, CancellationToken ct)
    {
        if (await FindLiveAsync(host, ct).ConfigureAwait(false) is null)
            return null;
        var body = await CallJobRouteAsync(host, JobsPath, "GET", ct).ConfigureAwait(false);
        return body.TryGetProperty("jobs", out var jobs) && jobs!.Kind == JsKind.Array ? jobs.Items : [];
    }

    public static async Task<Dictionary<string, string>?> LiveJobStatesAsync(JobHost host, CancellationToken ct)
    {
        if (await LiveJobRowsAsync(host, ct).ConfigureAwait(false) is not { } rows)
            return null;
        var states = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var row in rows)
            states[Text(row, "label")] = Text(row, "state");
        return states;
    }

    public static bool IsActive(string? state) => state is "running" or "backoff";

    public static bool IsInTable(JsValue config, string name)
    {
        ArgumentNullException.ThrowIfNull(config);
        return config.TryGetProperty(JobConfig.JobsConfigKey, out var table) && JsRecords.IsRecord(table) && table!.TryGetProperty(name, out _);
    }

    public static void AssertNoLiveInstance(JobHost host, string name)
    {
        ArgumentNullException.ThrowIfNull(host);
        var instance = ServicePidFile.PathOf(host.Paths.DaemonDir, name);
        if (ReadInstancePid(instance) is { } pid)
            throw new DaemonCliException($"job \"{name}\" still runs as pid {JsNumberText.Of(pid)} — stop it, or delete {instance} if that pid is not the job");
    }

    private static int? ReadInstancePid(string file)
    {
        string text;
        try
        {
            text = File.ReadAllText(file);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
        return ParseLeadingInt(text) is { } pid && pid is > 0 and <= int.MaxValue && PidProbe.IsAlive((int)pid) ? (int)pid : null;
    }

    private static long? ParseLeadingInt(string text)
    {
        var at = 0;
        while (at < text.Length && JsWhiteSpace.Is(text[at]))
            at++;
        var negative = at < text.Length && text[at] == '-';
        if (at < text.Length && text[at] is '-' or '+')
            at++;
        var start = at;
        long value = 0;
        while (at < text.Length && char.IsAsciiDigit(text[at]) && at - start < 18)
            value = value * 10 + (text[at++] - '0');
        return at == start ? null : negative ? -value : value;
    }

    public static async Task<DaemonHandle?> AssertDaemonAnswersAsync(JobHost host, string name, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        var recorded = PidFile.Read(host.Paths.PidPath);
        var live = await FindLiveAsync(host, ct).ConfigureAwait(false);
        if (live is null && recorded is not null && IsAlive(recorded.Pid))
            throw new DaemonCliException(
                $"dg daemon (pid {JsNumberText.Of(recorded.Pid)}) does not answer, so the state of job \"{name}\" is unknown — run dg daemon stop --force first"
            );
        return live;
    }

    private static bool IsAlive(double pid) => pid is >= 1 and <= int.MaxValue && pid == Math.Truncate(pid) && PidProbe.IsAlive((int)pid);

    public static string ResolveExecutable(JobHost host, string command, string prefix)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(command);
        if (command.Contains(Path.DirectorySeparatorChar, StringComparison.Ordinal))
        {
            var executable = Path.GetFullPath(command);
            if (!File.Exists(executable))
                throw new DaemonCliException($"{prefix} executable not found: {executable}");
            if (JobExecutables.CheckResolves(executable, host.Lifecycle.Env) is not null)
                throw new DaemonCliException($"{prefix} file is not executable: {executable}");
            return executable;
        }
        if (JobExecutables.CheckResolves(command, host.Lifecycle.Env) is { } problem)
            throw new DaemonCliException($"{prefix} {problem}");
        var found = ExecutableLookup.Which(command, host.Lifecycle.Env) ?? throw new DaemonCliException($"{prefix} executable \"{command}\" does not resolve on PATH");
        return Path.GetFullPath(found);
    }

    public static string FormatStatus(JsValue service)
    {
        ArgumentNullException.ThrowIfNull(service);
        service.TryGetProperty("pid", out var pid);
        service.TryGetProperty("lastExit", out var lastExit);
        service.TryGetProperty("nextRunAt", out var nextRunAt);
        service.TryGetProperty("error", out var error);
        List<string> parts =
        [
            Text(service, "label"),
            Text(service, "state"),
            pid is { Kind: JsKind.Null } ? "" : $"pid {JsText(pid)}",
            $"restarts {Text(service, "restarts")}",
            Truthy(lastExit) ? $"last {JsText(lastExit)}" : "",
            $"log {Text(service, "logFile")}",
            Truthy(nextRunAt) ? $"next {JsText(nextRunAt)}" : "",
            error is null or { Kind: JsKind.Null } ? "" : JsText(error),
        ];
        return JoinParts(parts);
    }

    public static string JoinParts(List<string> parts)
    {
        ArgumentNullException.ThrowIfNull(parts);
        var builder = new StringBuilder();
        foreach (var part in parts)
        {
            if (part.Length == 0)
                continue;
            if (builder.Length > 0)
                builder.Append("  ");
            builder.Append(part);
        }
        return builder.ToString();
    }

    public static string Text(JsValue owner, string name)
    {
        ArgumentNullException.ThrowIfNull(owner);
        owner.TryGetProperty(name, out var value);
        return JsText(value);
    }

    public static string JsText(JsValue? value) =>
        value switch
        {
            null => "undefined",
            { Kind: JsKind.Null } => "null",
            { Kind: JsKind.String } => value.AsString(),
            { Kind: JsKind.Number } => JsNumberText.Of(value.AsNumber()),
            { Kind: JsKind.Boolean } => value.AsBoolean() ? "true" : "false",
            { Kind: JsKind.Array } => string.Join(',', value.Items.Select(item => item.Kind is JsKind.Null ? "" : JsText(item))),
            _ => "[object Object]",
        };

    public static bool Truthy(JsValue? value) =>
        value switch
        {
            null or { Kind: JsKind.Null } => false,
            { Kind: JsKind.Boolean } => value.AsBoolean(),
            { Kind: JsKind.String } => value.AsString().Length > 0,
            { Kind: JsKind.Number } => value.AsNumber() is not 0 and not double.NaN,
            _ => true,
        };
}

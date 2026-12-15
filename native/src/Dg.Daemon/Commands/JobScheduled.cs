using System.Collections.Immutable;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Errors;
using Dg.Daemon.Http;
using Dg.Daemon.Jobs;
using Dg.Daemon.Jobs.Cron;
using Dg.Daemon.Store;

namespace Dg.Daemon.Commands;

/// <summary>One scheduled job of job list: a table entry, or a daemon.db row that has not moved to the table.</summary>
public sealed record ScheduledRow(string Name, string Mode, bool Enabled, string Schedule)
{
    public string? LastRunAt { get; init; }

    public string? NextRunAt { get; init; }

    public string? RenamedFrom { get; init; }

    public string? Invalid { get; init; }
}

/// <summary>The input of addScheduled.</summary>
public sealed record ScheduledInput(string Name, ImmutableArray<string> Argv, string Cwd)
{
    public string? Every { get; init; }

    public string? Schedule { get; init; }

    public string? Notify { get; init; }

    public bool Enabled { get; init; }

    public bool Feed { get; init; }

    public double? TimeoutMs { get; init; }

    public string? EnvFile { get; init; }

    public ImmutableArray<string> PassEnv { get; init; } = [];

    public CredentialList? Credentials { get; init; }
}

/// <summary>Port of commands/job-schedule.ts.</summary>
public static class JobScheduled
{
    private const int MaxNameLength = 64;
    private const double MsPerSecond = 1_000;
    private const double MsPerMinute = 60_000;
    private const double MsPerHour = 3_600_000;

    public static T WithStore<T>(JobHost host, Func<IJobStore, T> run)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(run);
        using var store = host.OpenStore();
        return run(store);
    }

    public static ImmutableArray<ScheduledRow> List(JobHost host)
    {
        ArgumentNullException.ThrowIfNull(host);
        var config = JobSupport.ReadTable(host);
        var parsed = JobConfig.ParseScheduledJobs(config, host.Now, host.Zone);
        var names = new HashSet<string>(StringComparer.Ordinal);
        foreach (var row in parsed)
            names.Add(row.Name);
        config.TryGetProperty(JobConfig.JobsConfigKey, out var table);
        return WithStore(
            host,
            store =>
            {
                var rows = ImmutableArray.CreateBuilder<ScheduledRow>();
                foreach (var row in parsed)
                {
                    var state = store.JobByLabel(row.Name);
                    if (row is AParsedJob { Entry: var entry })
                    {
                        rows.Add(RowOfEntry(entry, state is { MovedAt: not null } ? state : null));
                        continue;
                    }
                    JsValue? raw = null;
                    table?.TryGetProperty(row.Name, out raw);
                    rows.Add(RowOfRejected(row.Name, JsRecords.IsRecord(raw) ? raw! : null, ((RejectedJob)row).Error));
                }
                foreach (var job in store.UnmovedJobs())
                {
                    if (!names.Contains(job.Label))
                        rows.Add(RowOfUnmoved(job, host));
                }
                return rows.ToImmutable();
            }
        );
    }

    public static ScheduledRow? Find(JobHost host, string name)
    {
        foreach (var row in List(host))
        {
            if (row.Name == name)
                return row;
        }
        return null;
    }

    private static ScheduledRow RowOfEntry(JobEntry entry, StoredJob? state) =>
        new(entry.Name, entry.Mode == "schedule" ? "schedule" : "every", entry.Enabled, entry.Schedule ?? entry.Every ?? "")
        {
            LastRunAt = state?.LastRunAt,
            NextRunAt = entry.Enabled && state is not null ? state.NextRunAt : null,
            RenamedFrom = state?.RenamedFrom,
        };

    private static ScheduledRow RowOfRejected(string name, JsValue? entry, string error)
    {
        JsValue? schedule = null;
        JsValue? every = null;
        var hasSchedule = entry is not null && entry.TryGetProperty("schedule", out schedule);
        entry?.TryGetProperty("every", out every);
        var shown = schedule is not null and not { Kind: JsKind.Null } ? schedule
            : every is not null and not { Kind: JsKind.Null } ? every
            : JsRecords.String("");
        var enabled = entry is not null && entry.TryGetProperty("enabled", out var flag) && flag is { Kind: JsKind.Boolean } && flag.AsBoolean();
        return new ScheduledRow(name, hasSchedule ? "schedule" : "every", enabled, JobSupport.JsText(shown)) { Invalid = error };
    }

    private static ScheduledRow RowOfUnmoved(StoredJob job, JobHost host)
    {
        var name = JobNames.IsJobName(job.Label) ? job.Label : CleanName(job.Label);
        var cron = string.IsNullOrEmpty(job.CronExpr) ? null : job.CronExpr;
        return new ScheduledRow(job.Label, cron is null ? "every" : "schedule", job.Enabled, cron ?? FormatIntervalMs(job.IntervalMs ?? 0))
        {
            LastRunAt = job.LastRunAt,
            NextRunAt = job.Enabled ? job.NextRunAt : null,
            RenamedFrom = job.RenamedFrom,
            Invalid = RowProblem(job, name, host),
        };
    }

    public static string? RowProblem(StoredJob job, string name, JobHost host)
    {
        ArgumentNullException.ThrowIfNull(job);
        ArgumentNullException.ThrowIfNull(host);
        if (job.ArgvError is not null)
            return "its argv does not decrypt";
        if (!Directory.Exists(job.Cwd))
            return $"its cwd is gone: {job.Cwd}";
        if (string.IsNullOrEmpty(job.CronExpr) && (job.IntervalMs ?? 0) % 1000 != 0)
            return $"its interval is not a whole number of seconds: {JobSupport.JsText(job.IntervalMs is { } ms ? JsRecords.Number(ms) : null)} ms";
        return JobConfig.ParseJobEntry(name, RowEntry(job), host.Now, host.Zone) is RejectedJob rejected ? rejected.Error : null;
    }

    private static JsValue RowEntry(StoredJob job)
    {
        var entry = new List<KeyValuePair<string, JsValue>> { new("argv", JsRecords.Strings(job.Argv)), new("cwd", JsRecords.String(job.Cwd)) };
        entry.Add(
            string.IsNullOrEmpty(job.CronExpr)
                ? new("every", JsRecords.String(FormatIntervalMs(job.IntervalMs ?? 0)))
                : new("schedule", JsRecords.String(job.CronExpr))
        );
        if (job.Enabled)
            entry.Add(new("enabled", JsValue.True));
        if (!string.IsNullOrEmpty(job.NotifyIdentity))
            entry.Add(new("notify", JsRecords.String(job.NotifyIdentity)));
        entry.Add(new("feed", JsValue.True));
        return JsRecords.Object(entry);
    }

    public static string CleanName(string label)
    {
        ArgumentNullException.ThrowIfNull(label);
        var lower = label.ToLowerInvariant();
        var chars = new char[lower.Length];
        for (var i = 0; i < lower.Length; i++)
            chars[i] = lower[i] is (>= 'a' and <= 'z') or (>= '0' and <= '9') or '-' ? lower[i] : '-';
        var cleaned = new string(chars).TrimStart('-');
        if (cleaned.Length > MaxNameLength)
            cleaned = cleaned[..MaxNameLength];
        return cleaned.Length == 0 ? "job" : cleaned;
    }

    public static string FormatIntervalMs(double intervalMs)
    {
        if (intervalMs % MsPerHour == 0)
            return $"{JsNumberText.Of(intervalMs / MsPerHour)}h";
        if (intervalMs % MsPerMinute == 0)
            return $"{JsNumberText.Of(intervalMs / MsPerMinute)}m";
        return $"{JsNumberText.Of(Math.Max(1, Math.Round(intervalMs / MsPerSecond, MidpointRounding.AwayFromZero)))}s";
    }

    public static async Task AddAsync(JobHost host, ScheduledInput input, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(input);
        var mode = ModeOf(host, input);
        if (!Directory.Exists(input.Cwd))
            throw new DaemonCliException($"job add: --cwd: no such directory: {input.Cwd}");
        var feed = input.Feed || input.Enabled;
        var entry = new List<KeyValuePair<string, JsValue>> { new("argv", JsRecords.Strings(input.Argv)), new("cwd", JsRecords.String(input.Cwd)), mode };
        if (input.Enabled)
            entry.Add(new("enabled", JsValue.True));
        if (feed)
            entry.Add(new("feed", JsValue.True));
        if (input.Notify is not null)
            entry.Add(new("notify", JsRecords.String(input.Notify)));
        if (input.TimeoutMs is { } timeout)
            entry.Add(new("timeoutMs", JsRecords.Number(timeout)));
        if (input.EnvFile is not null)
            entry.Add(new("envFile", JsRecords.String(input.EnvFile)));
        if (input.PassEnv.Length > 0)
            entry.Add(new("passEnv", JsRecords.Strings(input.PassEnv)));
        if (input.Credentials is { } credentials)
        {
            entry.Add(new("credentials", JsRecords.Strings(credentials.Credentials)));
            entry.Add(new("grant", JsRecords.String(credentials.Grant)));
            if (credentials.CredentialEnv.Length > 0)
                entry.Add(new("credentialEnv", JobEntryFlags.EnvObject(credentials.CredentialEnv)));
        }
        var value = JsRecords.Object(entry);
        if (JobConfig.ParseJobEntry(input.Name, value, host.Now, host.Zone) is RejectedJob rejected)
            throw new DaemonCliException($"job add: {rejected.Error}");
        await JobSupport.EnsureMigratedAsync(host, ct).ConfigureAwait(false);
        await JobSupport
            .WithConfigLockAsync(
                host,
                () =>
                {
                    var config = JobSupport.ReadTable(host);
                    JobSupport.RequireMigrated(config);
                    if (JobSupport.IsInTable(config, input.Name))
                        throw Exists(input.Name);
                    if (WithStore(host, store => store.JobByLabel(input.Name)) is { MovedAt: null })
                        throw Exists(input.Name);
                    var first = input.Argv[0];
                    JobSupport.ResolveExecutable(
                        host,
                        Path.IsPathRooted(first) || !first.Contains(Path.DirectorySeparatorChar, StringComparison.Ordinal) ? first : Path.GetFullPath(first, input.Cwd),
                        "job add:"
                    );
                    JobSupport.WriteEntry(host, input.Name, value);
                    return ValueTask.FromResult(0);
                },
                ct
            )
            .ConfigureAwait(false);
    }

    private static KeyValuePair<string, JsValue> ModeOf(JobHost host, ScheduledInput input)
    {
        if (input.Schedule is not null)
        {
            try
            {
                CronSchedule.NextCronRun(input.Schedule, host.Now, host.Zone);
            }
            catch (Exception failure) when (failure is not OutOfMemoryException)
            {
                throw new DaemonCliException($"--schedule: {ErrorText.Describe(failure)}");
            }
            return new("schedule", JsRecords.String(input.Schedule));
        }
        return new("every", JsRecords.String(input.Every ?? ""));
    }

    public static DaemonCliException Exists(string name) => new($"a job named \"{name}\" already exists");

    public static Task SetEnabledAsync(JobHost host, string name, bool enabled, CancellationToken ct) =>
        WriteEntryAsync(
            host,
            name,
            entry =>
            {
                var next = new List<KeyValuePair<string, JsValue>>(entry.Properties) { new("enabled", JsRecords.Bool(enabled)) };
                return JsRecords.Object(next);
            },
            ct
        );

    private static async Task WriteEntryAsync(JobHost host, string name, Func<JsValue, JsValue> change, CancellationToken ct)
    {
        await JobSupport.EnsureMigratedAsync(host, ct).ConfigureAwait(false);
        await JobSupport
            .WithConfigLockAsync(
                host,
                () =>
                {
                    var config = JobSupport.ReadTable(host);
                    JobSupport.RequireMigrated(config);
                    JsValue? entry = null;
                    if (config.TryGetProperty(JobConfig.JobsConfigKey, out var table) && JsRecords.IsRecord(table))
                        table!.TryGetProperty(name, out entry);
                    if (!JsRecords.IsRecord(entry))
                        throw JobVerbs.NotFound(name);
                    JobSupport.WriteEntry(host, name, change(entry!));
                    return ValueTask.FromResult(0);
                },
                ct
            )
            .ConfigureAwait(false);
    }

    public static async Task RemoveAsync(JobHost host, string name, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        await JobSupport.EnsureMigratedAsync(host, ct).ConfigureAwait(false);
        await JobSupport
            .WithConfigLockAsync(
                host,
                () =>
                {
                    var config = JobSupport.ReadTable(host);
                    JobSupport.RequireMigrated(config);
                    var inTable = JobSupport.IsInTable(config, name);
                    WithStore(
                        host,
                        store =>
                        {
                            var row = store.JobByLabel(name);
                            if (!inTable && row is null or { MovedAt: not null })
                                throw JobVerbs.NotFound(name);
                            return row is not null && store.DeleteJob(row.Id);
                        }
                    );
                    if (inTable)
                        JobSupport.WriteEntry(host, name, null);
                    return ValueTask.FromResult(0);
                },
                ct
            )
            .ConfigureAwait(false);
    }

    public static async Task<string> RunNowAsync(JobHost host, string name, CancellationToken ct)
    {
        var status = await JobSupport.CallJobRouteAsync(host, JobSupport.JobPath(name, "start"), "POST", ct).ConfigureAwait(false);
        return $"{JobSupport.Text(status, "label")}  {JobSupport.Text(status, "state")}";
    }
}

using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Http;
using Dg.Daemon.Jobs;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Commands;

/// <summary>Port of listVerb and collectRows of commands/jobs.ts.</summary>
public static class JobListVerb
{
    private const string Empty = "no jobs — add one with `dg job add`";

    private sealed record Row(string Name, JsValue Json, string Line);

    public static async Task RunAsync(JobHost host, string? name, bool json, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        var (rows, scheduled) = await CollectAsync(host, ct).ConfigureAwait(false);
        rows = rows.FindAll(row => name is null || row.Name == name);
        scheduled = scheduled.FindAll(row => name is null || row.Name == name);
        if (name is not null && rows.Count + scheduled.Count == 0)
            throw JobVerbs.NotFound(name);
        if (json)
        {
            var all = new List<JsValue>(rows.Count + scheduled.Count);
            foreach (var row in rows)
                all.Add(row.Json);
            foreach (var row in scheduled)
                all.Add(row.Json);
            host.Say(Encoding.UTF8.GetString(JsJson.Stringify(JsRecords.Object([new("jobs", JsRecords.Array(all))]))));
            return;
        }
        if (rows.Count + scheduled.Count == 0)
        {
            host.Say(Empty);
            return;
        }
        foreach (var row in rows)
            host.Say(Sanitize.Apply(row.Line));
        foreach (var row in scheduled)
            host.Say(Sanitize.Apply(row.Line));
    }

    private static async Task<(List<Row> Rows, List<Row> Scheduled)> CollectAsync(JobHost host, CancellationToken ct)
    {
        var config = JobSupport.ReadTable(host);
        var registry = JobSourceRecords.Named(host);
        var live = await JobSupport.FindLiveAsync(host, ct).ConfigureAwait(false);
        IReadOnlyList<JsValue>? daemon = null;
        if (live is not null)
        {
            var body = await JobSupport.CallJobRouteAsync(host, JobSupport.JobsPath, "GET", ct).ConfigureAwait(false);
            daemon = body.TryGetProperty("jobs", out var jobs) && jobs!.Kind == JsKind.Array ? jobs.Items : [];
        }
        JsValue daemonUrl = live is null ? JsValue.Null : JsRecords.String($"http://127.0.0.1:{JsNumberText.Of(live.Port)}");
        var rows = new List<Row>();
        if (config.TryGetProperty(JobConfig.JobsConfigKey, out var table) && JsRecords.IsRecord(table))
        {
            foreach (var (name, raw) in table!.Properties)
            {
                var mode = ModeOf(raw);
                if (mode is "every" or "schedule")
                    continue;
                rows.Add(TableRow(host, name, raw, mode, daemon, daemonUrl, Mark(host, registry, name)));
            }
        }
        var scheduled = new List<Row>();
        foreach (var row in JobScheduled.List(host))
            scheduled.Add(ScheduledRowOf(row, Mark(host, registry, row.Name)));
        return (rows, scheduled);
    }

    private static Row TableRow(JobHost host, string name, JsValue raw, string mode, IReadOnlyList<JsValue>? daemon, JsValue daemonUrl, List<KeyValuePair<string, JsValue>> mark)
    {
        var entry = JsRecords.IsRecord(raw) ? raw : null;
        JsValue? known = null;
        foreach (var row in daemon ?? [])
        {
            if (row.TryGetProperty("label", out var label) && label is { Kind: JsKind.String } && label.AsString() == name)
            {
                known = row;
                break;
            }
        }
        var enabled = entry is not null && entry.TryGetProperty("enabled", out var flag) && flag is { Kind: JsKind.Boolean } && flag.AsBoolean();
        var state = daemon is null ? JsRecords.String("daemon not running") : NonNull(known, "state") ?? JsRecords.String("stopped");
        var pid = NonNull(known, "pid") ?? JsValue.Null;
        var restarts = NonNull(known, "restarts") ?? JsRecords.Number(0);
        var logFile = NonNull(known, "logFile") ?? JsRecords.String(JobLauncher.LogFile(host.Paths.LogDir, name));
        JsValue? cwdValue = null;
        entry?.TryGetProperty("cwd", out cwdValue);
        var cwd = cwdValue is { Kind: JsKind.String } ? cwdValue : JsValue.Null;
        JsValue? grant = null;
        entry?.TryGetProperty("grant", out grant);
        List<KeyValuePair<string, JsValue>> fields =
        [
            .. mark,
            new("name", JsRecords.String(name)),
            new("mode", JsRecords.String(mode)),
            new("enabled", JsRecords.Bool(enabled)),
            new("state", state),
            new("pid", pid),
            new("restarts", restarts),
            new("logFile", logFile),
            new("stateDir", StateDirOf(host, name)),
            new("cwd", cwd),
            new("daemonUrl", daemonUrl),
            new("grantFile", GrantFileOf(host, grant)),
        ];
        var line = JobSupport.JoinParts(
            [
                name,
                mode,
                enabled ? "enabled" : "disabled",
                JobSupport.JsText(state),
                pid.Kind == JsKind.Null ? "" : $"pid {JobSupport.JsText(pid)}",
                $"restarts {JobSupport.JsText(restarts)}",
                SourceText(mark),
                SourceStateText(name, mark),
            ]
        );
        return new Row(name, JsRecords.Object(fields), line);
    }

    private static JsValue? NonNull(JsValue? owner, string name) =>
        owner is not null && owner.TryGetProperty(name, out var value) && value!.Kind != JsKind.Null ? value : null;

    private static Row ScheduledRowOf(ScheduledRow row, List<KeyValuePair<string, JsValue>> mark)
    {
        List<KeyValuePair<string, JsValue>> fields =
        [
            new("name", JsRecords.String(row.Name)),
            new("mode", JsRecords.String(row.Mode)),
            new("enabled", JsRecords.Bool(row.Enabled)),
            new("schedule", JsRecords.String(row.Schedule)),
            new("lastRunAt", Nullable(row.LastRunAt)),
            new("nextRunAt", Nullable(row.NextRunAt)),
            new("renamedFrom", Nullable(row.RenamedFrom)),
        ];
        if (row.Invalid is not null)
            fields.Add(new("invalid", JsRecords.String(row.Invalid)));
        fields.AddRange(mark);
        var line = JobSupport.JoinParts(
            [
                row.Name,
                string.IsNullOrEmpty(row.RenamedFrom) ? "" : $"was \"{row.RenamedFrom}\"",
                row.Mode == "schedule" ? $"cron \"{row.Schedule}\"" : $"every {row.Schedule}",
                row.Enabled ? "enabled" : "disabled",
                $"last {row.LastRunAt ?? "never"}",
                $"next {row.NextRunAt ?? "-"}",
                string.IsNullOrEmpty(row.Invalid) ? "" : $"invalid: {row.Invalid}",
                SourceText(mark),
                SourceStateText(row.Name, mark),
            ]
        );
        return new Row(row.Name, JsRecords.Object(fields), line);
    }

    private static JsValue Nullable(string? text) => text is null ? JsValue.Null : JsRecords.String(text);

    private static List<KeyValuePair<string, JsValue>> Mark(JobHost host, IReadOnlyDictionary<string, SourceRecord> registry, string job) =>
        JobSources.FindRecordByJob(registry, job) switch
        {
            { Record: GitSourceRecord git } found =>
            [
                new("source", JsRecords.String(found.Source)),
                new("ref", Nullable(git.Ref)),
                new("sha", JsRecords.String(git.Sha)),
            ],
            { Record: PathSourceRecord path } found =>
            [
                new("source", JsRecords.String(found.Source)),
                new("path", JsRecords.String(path.Path)),
                new("sourceState", JsRecords.String(JobSourceRecords.StateOf(host, found.Source, path))),
            ],
            _ => [],
        };

    private static string? MarkText(List<KeyValuePair<string, JsValue>> mark, string key)
    {
        foreach (var (name, value) in mark)
        {
            if (name == key)
                return value.Kind == JsKind.String ? value.AsString() : null;
        }
        return null;
    }

    private static string SourceText(List<KeyValuePair<string, JsValue>> mark)
    {
        if (MarkText(mark, "source") is not { } source)
            return "";
        if (MarkText(mark, "path") is { } path)
            return $"{source} ({path})";
        return MarkText(mark, "sha") is { } sha ? $"{source}@{sha[..Math.Min(12, sha.Length)]}" : "";
    }

    private static string SourceStateText(string name, List<KeyValuePair<string, JsValue>> mark) =>
        MarkText(mark, "sourceState") switch
        {
            "changed" => $"source changed — run dg job update {name}",
            "missing" => $"source missing: {MarkText(mark, "path")}",
            "invalid" => $"source invalid: {MarkText(mark, "path")}",
            _ => "",
        };

    public static string ModeOf(JsValue? raw)
    {
        if (!JsRecords.IsRecord(raw))
            return "invalid";
        string? found = null;
        var count = 0;
        foreach (var key in (string[])["continuous", "schedule", "every"])
        {
            if (raw!.TryGetProperty(key, out _))
            {
                found = key;
                count++;
            }
        }
        return count == 1 ? found! : "invalid";
    }

    private static JsValue StateDirOf(JobHost host, string name)
    {
        try
        {
            return JsRecords.String(JobNames.JobStateDir(host.Paths.JobStateRoot, name));
        }
        catch (ArgumentException)
        {
            return JsValue.Null;
        }
    }

    private static JsValue GrantFileOf(JobHost host, JsValue? grant)
    {
        if (grant is not { Kind: JsKind.String })
            return JsValue.Null;
        return CredentialsFormat.ValidateGrantPrefix(grant.AsString()) is { IsOk: true } valid
            ? JsRecords.String(GrantTokenFile.PathOf(host.Paths.GrantsDir, valid.Value!))
            : JsValue.Null;
    }
}

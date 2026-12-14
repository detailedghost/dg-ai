using System.Collections.Immutable;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Jobs.Cron;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Jobs;

/// <summary>The job table parsers of jobs/config.ts.</summary>
public static class JobConfig
{
    public const string JobsConfigKey = "jobs";
    public const string JobNameRule = "must be 1-64 lowercase letters, digits or hyphens, starting with a letter or digit";
    public const int MaxEnvName = 64;
    public const long DefaultStopTimeoutMs = 5_000;
    public const long MaxStopTimeoutMs = 240_000;

    private const string ModeRule = "give exactly one of \"continuous\", \"schedule\" or \"every\"";
    private const int MaxCredentials = 16;
    private static readonly string[] ModeKeys = ["continuous", "schedule", "every"];
    private static readonly string[] ScheduledOnlyKeys = ["feed", "notify", "timeoutMs"];
    private static readonly HashSet<string> JobKeys =
    [
        "continuous", "schedule", "every", "argv", "cwd", "enabled", "feed", "notify", "timeoutMs", "credentials", "envFile",
        "passEnv", "stopTimeoutMs", "grant", "credentialEnv",
    ];

    public static string? EnvNameProblem(string name)
    {
        ArgumentNullException.ThrowIfNull(name);
        if (name.Length > MaxEnvName)
            return $"environment variable name is longer than {MaxEnvName} characters";
        var shown = JsRecords.Quote(name);
        if (name == "__proto__")
            return $"environment variable {shown} cannot hold a credential";
        if (!EnvKey.Matches(name))
            return $"environment variable {shown} must match ^[A-Za-z_][A-Za-z0-9_]*$";
        if (name.Length >= 3 && name[0] is 'd' or 'D' && name[1] is 'g' or 'G' && name[2] == '_')
            return $"environment variable {shown} starts with DG_, which dg sets";
        if (EnvNames.IsInjectionEnvName(name))
            return $"environment variable {shown} can change how a program loads code or finds its tools";
        return null;
    }

    public static bool IsContinuousEntry(JsValue? raw) => ModeOf(raw) is null or "continuous";

    public static ParsedJob ParseJobEntry(string name, JsValue? raw, DateTimeOffset now, TimeZoneInfo zone)
    {
        ArgumentNullException.ThrowIfNull(name);
        ArgumentNullException.ThrowIfNull(zone);
        return Check(name, raw, now, zone) switch
        {
            { Error: { } error } => new RejectedJob(name, error),
            { Entry: { Mode: "continuous" } entry } => new ContinuousJob(entry),
            { Entry: { } entry } => new ScheduledJob(entry),
            _ => throw new InvalidOperationException("a job entry check gave neither an entry nor an error"),
        };
    }

    public static ImmutableArray<ParsedJob> ParseJobs(JsValue config, DateTimeOffset now, TimeZoneInfo zone)
    {
        ArgumentNullException.ThrowIfNull(config);
        if (!config.TryGetProperty(JobsConfigKey, out var raw))
            return [];
        if (!JsRecords.IsRecord(raw))
            return [new RejectedJob(JobsConfigKey, "must be an object keyed by name")];
        var rows = ImmutableArray.CreateBuilder<ParsedJob>(raw!.Properties.Count);
        foreach (var (name, entry) in raw.Properties)
            rows.Add(ParseJobEntry(name, entry, now, zone));
        return rows.MoveToImmutable();
    }

    public static ImmutableArray<ParsedJob> ParseContinuousJobs(JsValue config, DateTimeOffset now, TimeZoneInfo zone) =>
        Filter(config, now, zone, continuous: true);

    public static ImmutableArray<ParsedJob> ParseScheduledJobs(JsValue config, DateTimeOffset now, TimeZoneInfo zone) =>
        Filter(config, now, zone, continuous: false);

    public static int CountEnabledScheduled(JsValue config, DateTimeOffset now, TimeZoneInfo zone)
    {
        var count = 0;
        foreach (var row in ParseScheduledJobs(config, now, zone))
        {
            if (row is AParsedJob { Entry.Enabled: true })
                count++;
        }
        return count;
    }

    private static ImmutableArray<ParsedJob> Filter(JsValue config, DateTimeOffset now, TimeZoneInfo zone, bool continuous)
    {
        ArgumentNullException.ThrowIfNull(config);
        config.TryGetProperty(JobsConfigKey, out var table);
        var isTable = JsRecords.IsRecord(table);
        if (!continuous && !isTable)
            return [];
        var rows = ImmutableArray.CreateBuilder<ParsedJob>();
        foreach (var row in ParseJobs(config, now, zone))
        {
            if (!isTable)
            {
                rows.Add(row);
                continue;
            }
            table!.TryGetProperty(row.Name, out var entry);
            if (IsContinuousEntry(entry) == continuous)
                rows.Add(row);
        }
        return rows.ToImmutable();
    }

    private static string? ModeOf(JsValue? raw)
    {
        if (!JsRecords.IsRecord(raw))
            return null;
        string? found = null;
        var present = 0;
        foreach (var key in ModeKeys)
        {
            if (raw!.TryGetProperty(key, out _))
            {
                present++;
                found = key;
            }
        }
        return present == 1 ? found : null;
    }

    private readonly record struct Checked(JobEntry? Entry, string? Error)
    {
        public static implicit operator Checked(string error) => new(null, error);

        public static implicit operator Checked(JobEntry entry) => new(entry, null);
    }

    private static Checked Check(string name, JsValue? value, DateTimeOffset now, TimeZoneInfo zone)
    {
        if (!JobNames.IsJobName(name))
            return $"label {JobNameRule}";
        if (!JsRecords.IsRecord(value))
            return "must be an object";
        var raw = value!;
        List<string>? unknown = null;
        foreach (var (key, _) in raw.Properties)
        {
            if (!JobKeys.Contains(key))
                (unknown ??= []).Add(key);
        }
        if (unknown is not null)
            return $"unknown key(s): {string.Join(", ", unknown)}";
        if (ModeOf(raw) is not { } declared)
            return ModeRule;
        var get = new Fields(raw);
        if (declared == "continuous" && !IsTrue(get["continuous"]))
            return "\"continuous\" must be true";
        var modeProblem = declared switch
        {
            "schedule" => CheckSchedule(get["schedule"], now, zone),
            "every" => CheckEvery(get["every"]),
            _ => null,
        };
        if (modeProblem is not null)
            return modeProblem;
        if (!IsArgv(get["argv"], declared != "continuous", out var argv))
            return "\"argv\" must be a non-empty array of non-empty strings";
        if (get["cwd"] is not { Kind: JsKind.String } cwdValue || !JobPaths.IsAbsolute(cwdValue.AsString()))
            return "\"cwd\" must be an absolute path";
        var envFile = get["envFile"];
        if (envFile is not null && (envFile.Kind != JsKind.String || !JobPaths.IsAbsolute(envFile.AsString())))
            return "\"envFile\" must be an absolute path";
        var enabled = get["enabled"];
        if (enabled is not null && enabled.Kind != JsKind.Boolean)
            return "\"enabled\" must be a boolean";
        if (!TryPassEnv(get["passEnv"], out var passEnv))
            return "\"passEnv\" must be an array of environment variable names";
        var stopValue = get["stopTimeoutMs"];
        if (declared != "continuous" && stopValue is not null)
            return "\"stopTimeoutMs\" needs \"continuous\"";
        var stopTimeoutMs = (double)DefaultStopTimeoutMs;
        if (stopValue is not null)
        {
            if (stopValue.Kind != JsKind.Number || !IsInteger(stopValue.AsNumber()))
                return $"\"stopTimeoutMs\" must be an integer from 1 to {MaxStopTimeoutMs}";
            stopTimeoutMs = stopValue.AsNumber();
        }
        if (stopTimeoutMs is < 1 or > MaxStopTimeoutMs)
            return $"\"stopTimeoutMs\" must be an integer from 1 to {MaxStopTimeoutMs}";
        var grant = get["grant"];
        if (grant is not null && (grant.Kind != JsKind.String || !CredentialsFormat.IsGrantPrefix(grant.AsString())))
            return "\"grant\" must be a credential grant prefix";
        if (declared == "continuous")
        {
            foreach (var key in ScheduledOnlyKeys)
            {
                if (get[key] is not null)
                    return $"\"{key}\" needs \"schedule\" or \"every\"";
            }
        }
        var feed = get["feed"];
        if (feed is not null && feed.Kind != JsKind.Boolean)
            return "\"feed\" must be a boolean";
        var notify = get["notify"];
        if (notify is not null)
        {
            if (notify.Kind != JsKind.String || notify.AsString().Length == 0)
                return "\"notify\" must be a string that is not empty";
            if (!IsTrue(feed))
                return "\"notify\" needs \"feed\": true";
        }
        var timeout = get["timeoutMs"];
        if (timeout is not null && (timeout.Kind != JsKind.Number || !IsInteger(timeout.AsNumber()) || timeout.AsNumber() < 1))
            return "\"timeoutMs\" must be a whole number of 1 or more";
        ImmutableArray<string> credentials = [];
        if (get["credentials"] is { } credentialList)
        {
            var problem = CheckCredentials(credentialList, grant, out credentials);
            if (problem is not null)
                return problem;
        }
        ImmutableArray<KeyValuePair<string, string>> credentialEnv = [];
        if (get["credentialEnv"] is { } bindings)
        {
            var problem = CheckCredentialEnv(bindings, grant, credentials, out credentialEnv);
            if (problem is not null)
                return problem;
        }
        return new JobEntry
        {
            Name = name,
            Mode = declared,
            Schedule = declared == "schedule" ? get["schedule"]!.AsString() : null,
            Every = declared == "every" ? get["every"]!.AsString() : null,
            Argv = argv,
            Cwd = cwdValue.AsString(),
            Enabled = IsTrue(enabled),
            Feed = IsTrue(feed),
            Notify = notify?.AsString(),
            TimeoutMs = timeout?.AsNumber(),
            Credentials = credentials,
            EnvFile = envFile?.AsString(),
            PassEnv = passEnv,
            StopTimeoutMs = (long)stopTimeoutMs,
            Grant = grant?.AsString(),
            CredentialEnv = credentialEnv,
        };
    }

    private readonly struct Fields(JsValue raw)
    {
        public JsValue? this[string key] => raw.TryGetProperty(key, out var value) ? value : null;
    }

    private static bool IsTrue(JsValue? value) => value is { Kind: JsKind.Boolean } && value.AsBoolean();

    private static bool IsInteger(double value) => double.IsFinite(value) && Math.Truncate(value) == value;

    private static string? CheckSchedule(JsValue? value, DateTimeOffset now, TimeZoneInfo zone)
    {
        if (value is not { Kind: JsKind.String })
            return "\"schedule\" must be a cron expression";
        try
        {
            CronSchedule.NextCronRun(value.AsString(), now, zone);
            return null;
        }
        catch (CronException error)
        {
            return $"\"schedule\": {error.Message}";
        }
    }

    private static string? CheckEvery(JsValue? value)
    {
        if (value is not { Kind: JsKind.String })
            return "\"every\" must be a duration such as 15m";
        return JobIntervals.TryParseEvery(value.AsString(), "every", out _, out var error) ? null : $"\"every\": {error}";
    }

    private static bool IsArgv(JsValue? value, bool allowEmptyArgs, out ImmutableArray<string> argv)
    {
        argv = [];
        if (value is not { Kind: JsKind.Array } || value.Items.Count == 0)
            return false;
        var parts = ImmutableArray.CreateBuilder<string>(value.Items.Count);
        for (var i = 0; i < value.Items.Count; i++)
        {
            var part = value.Items[i];
            if (part.Kind != JsKind.String)
                return false;
            var text = part.AsString();
            if ((text.Length == 0 && !(allowEmptyArgs && i > 0)) || text.Contains('\0', StringComparison.Ordinal))
                return false;
            parts.Add(text);
        }
        argv = parts.MoveToImmutable();
        return true;
    }

    private static bool TryPassEnv(JsValue? value, out ImmutableArray<string> passEnv)
    {
        passEnv = [];
        if (value is null)
            return true;
        if (value.Kind != JsKind.Array)
            return false;
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var names = ImmutableArray.CreateBuilder<string>();
        foreach (var item in value.Items)
        {
            if (item.Kind != JsKind.String || !EnvKey.Matches(item.AsString()))
                return false;
            if (seen.Add(item.AsString()))
                names.Add(item.AsString());
        }
        passEnv = names.ToImmutable();
        return true;
    }

    private static string? CheckCredentials(JsValue value, JsValue? grant, out ImmutableArray<string> names)
    {
        names = [];
        if (grant is null)
            return "\"credentials\" needs \"grant\"";
        if (value.Kind != JsKind.Array || value.Items.Count > MaxCredentials)
            return $"\"credentials\" must be an array of at most {MaxCredentials} credential names";
        var list = ImmutableArray.CreateBuilder<string>(value.Items.Count);
        foreach (var item in value.Items)
        {
            if (!IsCredentialUnder(item, grant.AsString()))
                return $"\"credentials\" holds a name that is not valid under the grant: {System.Text.Encoding.UTF8.GetString(JsJson.Stringify(item))}";
            list.Add(CredentialsFormat.JsLowerCase(item.AsString()));
        }
        names = list.MoveToImmutable();
        var distinct = new HashSet<string>(names, StringComparer.Ordinal);
        return distinct.Count != names.Length ? "\"credentials\" must not list a name two times" : null;
    }

    private static bool IsCredentialUnder(JsValue item, string grant)
    {
        if (item.Kind != JsKind.String || item.AsString().Length == 0)
            return false;
        foreach (var segment in item.AsString().Split('/'))
        {
            if (segment is "" or "." or "..")
                return false;
        }
        return CredentialsFormat.ValidateName($"{grant}/{item.AsString()}").IsOk;
    }

    private static string? CheckCredentialEnv(
        JsValue value,
        JsValue? grant,
        ImmutableArray<string> credentials,
        out ImmutableArray<KeyValuePair<string, string>> bound
    )
    {
        bound = [];
        if (grant is null)
            return "\"credentialEnv\" needs \"grant\"";
        if (!JsRecords.IsRecord(value))
            return "\"credentialEnv\" must be an object of variable names";
        if (value.Properties.Count > 0 && grant.Kind == JsKind.String && CredentialsFormat.IsReservedPrefix(grant.AsString()))
            return $"\"credentialEnv\" cannot use the reserved credential prefix \"{grant.AsString()}\"";
        var pairs = ImmutableArray.CreateBuilder<KeyValuePair<string, string>>(value.Properties.Count);
        foreach (var (name, credential) in value.Properties)
        {
            if (EnvNameProblem(name) is { } problem)
                return $"\"credentialEnv\": {problem}";
            var listed = credential.Kind == JsKind.String ? CredentialsFormat.JsLowerCase(credential.AsString()) : null;
            if (listed is null || !credentials.Contains(listed))
                return $"\"credentialEnv\" binds {JsRecords.Quote(name)} to a credential that is not in \"credentials\"";
            pairs.Add(new(name, listed));
        }
        bound = pairs.MoveToImmutable();
        return null;
    }
}

using System.Collections.Immutable;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Commands.Cli;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Commands;

/// <summary>The entry flags of job add and job update, read from the parse result.</summary>
public sealed record EntryFlags
{
    public string? Name { get; init; }

    public bool Continuous { get; init; }

    public string? Schedule { get; init; }

    public string? Every { get; init; }

    public string? Timeout { get; init; }

    public bool Feed { get; init; }

    public string? Notify { get; init; }

    public string? EnvFile { get; init; }

    public ImmutableArray<string>? Env { get; init; }

    public string? StopTimeout { get; init; }

    public string? Cwd { get; init; }

    public bool Yes { get; init; }

    public ImmutableArray<string>? Credential { get; init; }

    public static EntryFlags Of(CliResult.Matched parsed)
    {
        ArgumentNullException.ThrowIfNull(parsed);
        return new EntryFlags
        {
            Name = Value(parsed, "name"),
            Continuous = Flag(parsed, "continuous"),
            Schedule = Value(parsed, "schedule"),
            Every = Value(parsed, "every"),
            Timeout = Value(parsed, "timeout"),
            Feed = Flag(parsed, "feed"),
            Notify = Value(parsed, "notify"),
            EnvFile = Value(parsed, "envFile"),
            Env = List(parsed, "env"),
            StopTimeout = Value(parsed, "stopTimeout"),
            Cwd = Value(parsed, "cwd"),
            Yes = Flag(parsed, "yes"),
            Credential = List(parsed, "credential"),
        };
    }

    public static bool Flag(CliResult.Matched parsed, string name) =>
        parsed.Options.TryGetValue(name, out var value) && value.Value is true;

    public static string? Value(CliResult.Matched parsed, string name) =>
        parsed.Options.TryGetValue(name, out var value) && value.Value is string text ? text : null;

    private static ImmutableArray<string>? List(CliResult.Matched parsed, string name) =>
        parsed.Options.TryGetValue(name, out var value) && value.Value is IReadOnlyList<string> items ? [.. items] : null;
}

/// <summary>The parts checkEntryFlags reads from the flags.</summary>
public sealed record EntryParts(ImmutableArray<string> Names, string? CronText, double? StopTimeoutMs, double? TimeoutMs);

/// <summary>The --credential list of an add or an update; dg sets the grant to the job name.</summary>
public sealed record CredentialList(ImmutableArray<string> Credentials, string Grant, ImmutableArray<KeyValuePair<string, string>> CredentialEnv);

/// <summary>Port of commands/job-entry.ts and the credential helpers of job-source.ts.</summary>
public static class JobEntryFlags
{
    private const string EnvTextRule = "--credential: the text after = must be a variable name such as API_KEY";

    public static double Duration(string value, string flag, string prefix) =>
        JobIntervals.TryDuration(value, flag, prefix, out var milliseconds, out var error) ? milliseconds : throw new DaemonCliException(error!);

    public static void AssertOneMode(EntryFlags flags, string prefix)
    {
        ArgumentNullException.ThrowIfNull(flags);
        var count = (flags.Continuous ? 1 : 0) + (flags.Every is null ? 0 : 1) + (flags.Schedule is null ? 0 : 1);
        if (count != 1)
            throw new DaemonCliException($"{prefix}: give one of --continuous, --schedule or --every");
    }

    public static EntryParts CheckEntryFlags(EntryFlags flags, string prefix)
    {
        ArgumentNullException.ThrowIfNull(flags);
        var names = new List<string>();
        foreach (var name in flags.Env ?? [])
        {
            if (!names.Contains(name))
                names.Add(name);
        }
        foreach (var name in names)
        {
            if (name.Contains('=', StringComparison.Ordinal))
                throw new DaemonCliException($"{prefix}: --env takes a variable name — put a value in the file of --env-file");
        }
        return new EntryParts(
            [.. names],
            flags.Schedule,
            flags.StopTimeout is null ? null : Duration(flags.StopTimeout, "--stop-timeout", prefix),
            flags.Timeout is null ? null : Duration(flags.Timeout, "--timeout", prefix)
        );
    }

    public static JsValue EntryFromFlags(EntryFlags flags, EntryParts parts, IReadOnlyList<string> argv, string cwd, CredentialList? credentials)
    {
        ArgumentNullException.ThrowIfNull(flags);
        ArgumentNullException.ThrowIfNull(parts);
        var entry = new List<KeyValuePair<string, JsValue>> { new("argv", JsRecords.Strings(argv)), new("cwd", JsRecords.String(cwd)) };
        if (flags.Continuous)
            entry.Add(new("continuous", JsValue.True));
        AddCredentials(entry, credentials);
        if (parts.CronText is not null)
            entry.Add(new("schedule", JsRecords.String(parts.CronText)));
        if (flags.Every is not null)
            entry.Add(new("every", JsRecords.String(flags.Every)));
        if (flags.EnvFile is not null)
            entry.Add(new("envFile", JsRecords.String(Path.GetFullPath(flags.EnvFile))));
        if (parts.Names.Length > 0)
            entry.Add(new("passEnv", JsRecords.Strings(parts.Names)));
        if (parts.StopTimeoutMs is { } stop)
            entry.Add(new("stopTimeoutMs", JsRecords.Number(stop)));
        if (flags.Feed)
            entry.Add(new("feed", JsValue.True));
        if (flags.Notify is not null)
            entry.Add(new("notify", JsRecords.String(flags.Notify)));
        if (parts.TimeoutMs is { } timeout)
            entry.Add(new("timeoutMs", JsRecords.Number(timeout)));
        return JsRecords.Object(entry);
    }

    public static void AddCredentials(List<KeyValuePair<string, JsValue>> entry, CredentialList? credentials)
    {
        ArgumentNullException.ThrowIfNull(entry);
        if (credentials is null)
            return;
        entry.Add(new("credentials", JsRecords.Strings(credentials.Credentials)));
        entry.Add(new("grant", JsRecords.String(credentials.Grant)));
        if (credentials.CredentialEnv.Length > 0)
            entry.Add(new("credentialEnv", EnvObject(credentials.CredentialEnv)));
    }

    public static JsValue EnvObject(IEnumerable<KeyValuePair<string, string>> bound)
    {
        ArgumentNullException.ThrowIfNull(bound);
        var pairs = new List<KeyValuePair<string, JsValue>>();
        foreach (var (variable, credential) in bound)
            pairs.Add(new(variable, JsRecords.String(credential)));
        return JsRecords.Object(pairs);
    }

    public static CredentialList? CredentialListFor(IReadOnlyList<string>? values, string jobName)
    {
        if (values is null || values.Count == 0)
            return null;
        var names = new List<string>();
        var bound = new List<KeyValuePair<string, string>>();
        foreach (var value in values)
        {
            var at = value.IndexOf('=', StringComparison.Ordinal);
            var name = (at < 0 ? value : value[..at]).ToLowerInvariant();
            if (name.Length == 0)
                throw new DaemonCliException("--credential takes a name");
            if (!names.Contains(name))
                names.Add(name);
            if (at < 0)
                continue;
            var variable = value[(at + 1)..];
            if (variable.Length > JobConfig.MaxEnvName || !EnvKey.Matches(variable))
                throw new DaemonCliException(EnvTextRule);
            if (JobConfig.EnvNameProblem(variable) is { } problem)
                throw new DaemonCliException($"--credential {name}: {problem}");
            var earlier = bound.FindIndex(pair => pair.Key == variable);
            if (earlier >= 0 && bound[earlier].Value != name)
                throw new DaemonCliException($"environment variable {JsRecords.Quote(variable)} is bound to two credentials");
            if (earlier >= 0)
                bound[earlier] = new(variable, name);
            else
                bound.Add(new(variable, name));
        }
        return new CredentialList([.. names], jobName, [.. bound]);
    }

    /// <summary>The one clash check for a credential prefix: a reserved name, a job, a grant or a source.</summary>
    public static void AssertPrefixFree(string name, JsValue config, IEnumerable<string> sources, string errorPrefix)
    {
        ArgumentNullException.ThrowIfNull(name);
        ArgumentNullException.ThrowIfNull(config);
        ArgumentNullException.ThrowIfNull(sources);
        var lower = name.ToLowerInvariant();
        if (CredentialsFormat.IsReservedPrefix(lower))
            throw new DaemonCliException($"{errorPrefix} \"{name}\" is a reserved name — give another one with --name");
        if (config.TryGetProperty(JobConfig.JobsConfigKey, out var table) && JsRecords.IsRecord(table))
        {
            foreach (var (job, entry) in table!.Properties)
            {
                var grant = JsRecords.IsRecord(entry) && entry.TryGetProperty("grant", out var found) && found!.Kind == JsKind.String ? found.AsString() : "";
                if (job.ToLowerInvariant() == lower || grant.ToLowerInvariant() == lower)
                    throw Taken(errorPrefix, name, job);
            }
        }
        foreach (var source in sources)
        {
            if (source.ToLowerInvariant() == lower)
                throw Taken(errorPrefix, name, name);
        }
    }

    private static DaemonCliException Taken(string errorPrefix, string name, string by) =>
        new($"{errorPrefix} \"{name}\" is already used as a credential prefix by {by}");
}

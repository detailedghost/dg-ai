using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Commands.Cli;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Commands;

/// <summary>Port of updateVerb of commands/jobs.ts; a git or folder source goes to updateSource or updateLocal.</summary>
public static class JobUpdateVerb
{
    private static readonly string[] ModeKeys = ["continuous", "schedule", "every"];

    private static readonly string[] UpdateFlagKeys = ["continuous", "schedule", "every", "timeout", "feed", "notify", "credential"];

    public static bool Native(JobHost host, CliResult.Matched parsed) => true;

    public static async Task RunAsync(JobHost host, CliResult.Matched parsed, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(parsed);
        var name = parsed.Arguments[0];
        var flags = EntryFlags.Of(parsed);
        if (JobSourceRecords.RecordOf(host, name)?.Record is (GitSourceRecord or PathSourceRecord { DeclarationHash: not null }) and var record)
        {
            if (UpdateFlagKeys.Any(key => parsed.Options.TryGetValue(key, out var value) && value.Source == OptionValue.Cli))
                throw Stop($"the {(record is GitSourceRecord ? "repository" : "folder")} declares this in its \"dg\" block");
            if (record is GitSourceRecord)
                await Job.UpdateSource.GitAsync(host, name, flags.Yes, ct).ConfigureAwait(false);
            else
                await Job.UpdateSource.LocalAsync(host, name, ct).ConfigureAwait(false);
            return;
        }
        var given = new List<KeyValuePair<string, JsValue>>();
        if (flags.Continuous)
            given.Add(new("continuous", JsValue.True));
        if (flags.Schedule is not null)
            given.Add(new("schedule", JsRecords.String(flags.Schedule)));
        if (flags.Every is not null)
            given.Add(new("every", JsRecords.String(flags.Every)));
        if (given.Count > 1)
            throw Stop("give one of --continuous, --schedule or --every");
        var credentials = flags.Credential is null ? null : JobEntryFlags.CredentialListFor(flags.Credential, name);
        var changes = new List<KeyValuePair<string, JsValue>>(given);
        if (flags.Feed)
            changes.Add(new("feed", JsValue.True));
        if (flags.Notify is not null)
            changes.Add(new("notify", JsRecords.String(flags.Notify)));
        if (flags.Timeout is not null)
            changes.Add(new("timeoutMs", JsRecords.Number(JobEntryFlags.Duration(flags.Timeout, "--timeout", "job update"))));
        if (File.Exists(host.Paths.DaemonConfigPath))
            await JobSupport.EnsureMigratedAsync(host, ct).ConfigureAwait(false);
        if (!JobSupport.IsInTable(JobSupport.ReadTable(host), name))
            throw JobVerbs.NotFound(name);
        if (changes.Count == 0 && credentials is null)
        {
            if (flags.Yes)
            {
                host.Say("nothing to change");
                return;
            }
            throw Stop("give a flag to change");
        }
        await JobSupport
            .WithConfigLockAsync(
                host,
                () =>
                {
                    Write(host, name, given.Count > 0, changes, credentials);
                    return ValueTask.FromResult(0);
                },
                ct
            )
            .ConfigureAwait(false);
        host.Say($"updated job \"{name}\"");
        var changed = new List<string>();
        foreach (var (key, _) in changes)
            changed.Add(key);
        if (credentials is not null)
            changed.Add("credentials");
        host.Say($"changed {string.Join(", ", changed)}");
        if (credentials is not null)
            host.Say($"next: dg job setup {name}");
        Dictionary<string, string>? states;
        try
        {
            states = await JobSupport.LiveJobStatesAsync(host, ct).ConfigureAwait(false);
        }
        catch (Exception failure) when (failure is not OutOfMemoryException and not OperationCanceledException)
        {
            states = null;
        }
        if (JobVerbs.IsActive(states, name))
            host.Say($"next: dg job restart {name}");
    }

    private static void Write(JobHost host, string name, bool modeGiven, List<KeyValuePair<string, JsValue>> changes, CredentialList? credentials)
    {
        var config = JobSupport.ReadTable(host);
        JobSupport.RequireMigrated(config);
        var entry = JobVerbs.TableEntryOrNull(config, name);
        if (!JsRecords.IsRecord(entry))
            throw new DaemonCliException($"job \"{name}\" in {host.Paths.DaemonConfigPath} is not an object");
        var next = new List<KeyValuePair<string, JsValue>>();
        foreach (var property in entry!.Properties)
        {
            if (!modeGiven || Array.IndexOf(ModeKeys, property.Key) < 0)
                next.Add(property);
        }
        entry.TryGetProperty("credentials", out var listedValue);
        List<JsValue> listed = listedValue is { Kind: JsKind.Array } ? [.. listedValue.Items] : [];
        entry.TryGetProperty("grant", out var grant);
        if (credentials is not null)
            CheckCredentials(host, config, name, grant);
        List<KeyValuePair<string, JsValue>> known =
            entry.TryGetProperty("credentialEnv", out var knownValue) && JsRecords.IsRecord(knownValue) ? [.. knownValue!.Properties] : [];
        var bound = new List<KeyValuePair<string, JsValue>>(known);
        foreach (var (variable, credential) in credentials?.CredentialEnv ?? [])
        {
            var at = known.FindIndex(pair => pair.Key == variable);
            if (at >= 0 && !IsString(known[at].Value, credential))
                throw Stop($"environment variable {JsRecords.Quote(variable)} is bound to two credentials");
            var index = bound.FindIndex(pair => pair.Key == variable);
            if (index >= 0)
                bound[index] = new(variable, JsRecords.String(credential));
            else
                bound.Add(new(variable, JsRecords.String(credential)));
        }
        next.AddRange(changes);
        if (bound.Count > 0)
            next.Add(new("credentialEnv", JsRecords.Object(bound)));
        if (credentials is not null)
        {
            var merged = new List<JsValue>(listed);
            foreach (var item in credentials.Credentials)
            {
                if (!listed.Exists(value => IsString(value, item)))
                    merged.Add(JsRecords.String(item));
            }
            next.Add(new("credentials", JsRecords.Array(merged)));
            next.Add(new("grant", grant is null or { Kind: JsKind.Null } ? JsRecords.String(credentials.Grant) : grant));
        }
        var value = JsRecords.Object(next);
        if (JobConfig.ParseJobEntry(name, value, host.Now, host.Zone) is RejectedJob rejected)
            throw Stop(rejected.Error);
        JobSupport.WriteEntry(host, name, value);
    }

    private static void CheckCredentials(JobHost host, JsValue config, string name, JsValue? grant)
    {
        if (grant is { Kind: JsKind.String } && grant.AsString() != name)
            throw Stop($"the job uses the credential prefix \"{grant.AsString()}\", not its own name");
        var others = new List<KeyValuePair<string, JsValue>>();
        if (config.TryGetProperty(JobConfig.JobsConfigKey, out var table) && table is not null)
        {
            foreach (var job in table.Properties)
            {
                if (job.Key != name)
                    others.Add(job);
            }
        }
        var rest = new List<KeyValuePair<string, JsValue>>(config.Properties) { new(JobConfig.JobsConfigKey, JsRecords.Object(others)) };
        var sources = new List<string>();
        foreach (var (source, record) in JobSupport.Guard(() => JobSources.ReadNamedSources(JobSourceRecords.PathsOf(host))))
        {
            if (!(source == name && record is PathSourceRecord))
                sources.Add(source);
        }
        JobEntryFlags.AssertPrefixFree(name, JsRecords.Object(rest), sources, "job update:");
    }

    private static bool IsString(JsValue? value, string text) => value is { Kind: JsKind.String } && value.AsString() == text;

    private static DaemonCliException Stop(string message) => new($"job update: {message}");
}

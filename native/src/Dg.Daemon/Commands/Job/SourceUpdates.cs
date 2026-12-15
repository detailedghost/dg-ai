using System.Collections.Immutable;
using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Config;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Commands.Job;

/// <summary>The setupDone mark after an update, and the jobs it took out.</summary>
public sealed record SetupReset(ImmutableArray<string>? SetupDone, ImmutableArray<string> Reset);

/// <summary>The replaced and created lines of writeBlockEntries.</summary>
public sealed record BlockWrite(ImmutableArray<string> Replaced, ImmutableArray<string> Created);

/// <summary>The shared update helpers of job-source.ts and job-update.ts.</summary>
public static class SourceUpdates
{
    private static readonly string[] RepositoryKeys =
        ["argv", "cwd", "continuous", "schedule", "every", "feed", "notify", "timeoutMs", "credentials", "credentialEnv", "grant", "envFile", "stopTimeoutMs"];

    public static string Json(JsValue? value) => value is null ? "undefined" : Encoding.UTF8.GetString(JsJson.Stringify(value));

    public static bool SameValue(JsValue? a, JsValue? b) => Json(a) == Json(b);

    private static Dictionary<string, string> SourcesOf(JsValue credentials)
    {
        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (name, detail) in credentials.Properties)
        {
            var source = JsRecords.IsRecord(detail) && detail.TryGetProperty("source", out var raw) && raw is { Kind: not JsKind.Null } ? raw : JsValue.Null;
            map[name.ToLowerInvariant()] = Json(source);
        }
        return map;
    }

    /// <summary>Takes each job whose credential source changed out of setupDone, so a refresh answers 409 until setup runs.</summary>
    public static SetupReset ResetSetupOnSourceChange(JsValue was, IReadOnlyList<string>? setupDone, JsValue now, ImmutableArray<DeclaredJob> jobs)
    {
        ArgumentNullException.ThrowIfNull(was);
        ArgumentNullException.ThrowIfNull(now);
        if (setupDone is null)
            return new SetupReset(null, []);
        var before = SourcesOf(was);
        var after = SourcesOf(now);
        var reset = ImmutableArray.CreateBuilder<string>();
        foreach (var (name, entry) in jobs)
        {
            if (!setupDone.Contains(name))
                continue;
            foreach (var key in SourceRequest.Strings(entry, "credentials"))
            {
                if (before.GetValueOrDefault(key, "null") != after.GetValueOrDefault(key, "null"))
                {
                    reset.Add(name);
                    break;
                }
            }
        }
        var taken = reset.ToImmutable();
        return new SetupReset([.. setupDone.Where(name => !taken.Contains(name))], taken);
    }

    /// <summary>Writes the repository keys of each job and keeps the keys that a block cannot set.</summary>
    public static BlockWrite WriteBlockEntries(JobHost host, JsValue config, ImmutableArray<DeclaredJob> jobs)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(config);
        var table = config.TryGetProperty(JobConfig.JobsConfigKey, out var raw) && JsRecords.IsRecord(raw) ? raw! : JsRecords.Object([]);
        var replaced = ImmutableArray.CreateBuilder<string>();
        var created = ImmutableArray.CreateBuilder<string>();
        foreach (var (name, entry) in jobs)
        {
            if (!table.TryGetProperty(name, out var stored) || !JsRecords.IsRecord(stored))
            {
                ConfigStore.WriteJobEntry(host.Paths.DaemonConfigPath, name, entry);
                SourceKit.EnsureStateFolder(JobNames.JobStateDir(host.Paths.JobStateRoot, name), SourceKit.UpdatePrefix);
                created.Add(name);
                continue;
            }
            var next = stored!.Properties.Where(pair => !RepositoryKeys.Contains(pair.Key)).Aggregate(JsRecords.Object([]), (merged, pair) => SourceBuilds.With(merged, pair.Key, pair.Value));
            foreach (var (key, value) in entry.Properties)
                next = SourceBuilds.With(next, key, value);
            foreach (var key in RepositoryKeys)
            {
                stored.TryGetProperty(key, out var before);
                next.TryGetProperty(key, out var after);
                if (!SameValue(before, after))
                    replaced.Add($"replaced {name}.{key}");
            }
            ConfigStore.WriteJobEntry(host.Paths.DaemonConfigPath, name, next);
        }
        return new BlockWrite(replaced.ToImmutable(), created.ToImmutable());
    }

    public static async Task RefuseLiveJobsAsync(JobHost host, string via, IEnumerable<string> names, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        if (await JobSupport.AssertDaemonAnswersAsync(host, via, ct).ConfigureAwait(false) is null)
            return;
        var states = await JobSupport.LiveJobStatesAsync(host, ct).ConfigureAwait(false);
        foreach (var name in names)
        {
            if (states is not null && states.TryGetValue(name, out var state) && JobSupport.IsActive(state))
                throw new DaemonCliException($"job \"{name}\" is {state} — stop it first with dg job stop {name}");
        }
    }

    public static ImmutableArray<DeclaredJob> DeclaredJobsOf(JsValue config, IEnumerable<string> names)
    {
        ArgumentNullException.ThrowIfNull(config);
        var jobs = ImmutableArray.CreateBuilder<DeclaredJob>();
        foreach (var name in names)
        {
            if (JobVerbs.TableEntryOrNull(config, name) is { Kind: JsKind.Object or JsKind.Array } entry)
                jobs.Add(new DeclaredJob(name, entry));
        }
        return jobs.ToImmutable();
    }

    public static string StateKey(SourceState state)
    {
        ArgumentNullException.ThrowIfNull(state);
        var registry = JsRecords.Object(state.Registry.Select(pair => new KeyValuePair<string, JsValue>(pair.Key, JobSources.ToJson(pair.Value))));
        return $"{Json(state.Config)}\n{Json(registry)}";
    }
}

using System.Collections.Immutable;
using Dg.Core.Json;
using Dg.Daemon.State;

namespace Dg.Daemon.Jobs;

/// <summary>The jobs table of the config fact; a message with no config fact sees no jobs.</summary>
internal static class JobTable
{
    public static ImmutableArray<ParsedJob> Scheduled(MessageFacts facts, TimeZoneInfo zone) =>
        facts.JobsConfig is { } config ? JobConfig.ParseScheduledJobs(config, facts.Now, zone) : [];

    public static ImmutableArray<ParsedJob> Continuous(MessageFacts facts, TimeZoneInfo zone) =>
        facts.JobsConfig is { } config ? JobConfig.ParseContinuousJobs(config, facts.Now, zone) : [];

    public static ParsedJob? Find(ImmutableArray<ParsedJob> rows, string label)
    {
        foreach (var row in rows)
        {
            if (row.Name == label)
                return row;
        }
        return null;
    }

    public static int EnabledScheduled(JsValue? config, DateTimeOffset now, TimeZoneInfo zone) =>
        config is null ? 0 : JobConfig.CountEnabledScheduled(config, now, zone);
}

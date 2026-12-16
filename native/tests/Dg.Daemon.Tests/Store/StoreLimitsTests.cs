using System.Globalization;
using System.Text.RegularExpressions;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Store;

public sealed partial class StoreLimitsTests
{
    private static readonly string Source = File.ReadAllText(RepoPaths.Combine("pkg", "dg-daemon", "src", "store", "index.ts"));

    private static int Constant(Regex pattern) =>
        int.Parse(pattern.Match(Source).Groups[1].Value.Replace("_", "", StringComparison.Ordinal), CultureInfo.InvariantCulture);

    [Fact]
    public void Limits_RetentionAndLeaseDefaults_MatchTheBunStore()
    {
        Assert.Equal(StoreLimits.MessageRetentionRowLimit, Constant(RetentionPattern()));
        Assert.Equal(StoreLimits.DefaultClaimLeaseMs, Constant(LeasePattern()));
        Assert.Equal(StoreLimits.HistoryTailBatchRows, Constant(BatchPattern()));
    }

    [Fact]
    public void Limits_SessionIds_MatchTheBunConstants()
    {
        Assert.Equal("__scheduler__", StoreSessionIds.Scheduler);
        Assert.Equal("__overwatch__", StoreSessionIds.Overwatch);
        Assert.Contains($"SCHEDULER_SESSION_ID = \"{StoreSessionIds.Scheduler}\"", Source, StringComparison.Ordinal);
    }

    [GeneratedRegex(@"MESSAGE_RETENTION_ROW_LIMIT = ([\d_]+)")]
    private static partial Regex RetentionPattern();

    [GeneratedRegex(@"DEFAULT_CLAIM_LEASE_MS = ([\d_]+)")]
    private static partial Regex LeasePattern();

    [GeneratedRegex(@"HISTORY_TAIL_BATCH_ROWS = ([\d_]+)")]
    private static partial Regex BatchPattern();
}

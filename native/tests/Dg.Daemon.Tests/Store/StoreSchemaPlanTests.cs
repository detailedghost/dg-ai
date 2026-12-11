using System.Text.RegularExpressions;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Store;

public sealed partial class StoreSchemaPlanTests : IDisposable
{
    private readonly StoreHome _home = new();

    public StoreSchemaPlanTests() => Assert.IsType<DaemonDbOpened>(DaemonDb.Open(_home.DbPath, new DaemonDbOptions())).Db.Dispose();

    public void Dispose() => _home.Dispose();

    private string Plan(string sql)
    {
        using var raw = RawDb.Open(_home.DbPath);
        using var command = raw.CreateCommand();
        command.CommandText = "EXPLAIN QUERY PLAN " + sql;
        foreach (var name in ParameterPattern().Matches(sql).Select(match => match.Value).Distinct(StringComparer.Ordinal))
            command.Parameters.AddWithValue(name, DBNull.Value);
        using var reader = command.ExecuteReader();
        var details = new List<string>();
        while (reader.Read())
            details.Add(reader.GetString(reader.GetOrdinal("detail")));
        return string.Join(" | ", details);
    }

    [Fact]
    public void ClaimSql_SeeksThePendingIndexInsteadOfScanningMessages()
    {
        var plan = Plan(MessageSql.Claim);

        Assert.Contains("USING INDEX idx_messages_pending", plan, StringComparison.Ordinal);
        Assert.DoesNotContain("SCAN messages", plan, StringComparison.Ordinal);
    }

    [Fact]
    public void AckSql_SeeksTheClaimIdIndexInsteadOfTheSessionHistory()
    {
        var plan = Plan(MessageSql.Ack);

        Assert.Contains("USING INDEX idx_messages_claim_id", plan, StringComparison.Ordinal);
        Assert.DoesNotContain("USING INDEX idx_messages_session_seq", plan, StringComparison.Ordinal);
    }

    [Fact]
    public void PeekAllSql_SeeksTheSessionSeqIndexInsteadOfScanningMessages()
    {
        var plan = Plan(MessageSql.PeekAll);

        Assert.Contains("USING INDEX idx_messages_session_seq", plan, StringComparison.Ordinal);
        Assert.DoesNotContain("SCAN messages", plan, StringComparison.Ordinal);
    }

    [Fact]
    public void PruneBoundarySql_SeeksACoveringSessionSeqIndex()
    {
        var plan = Plan(MessageSql.PruneBoundary);

        Assert.Contains("USING COVERING INDEX idx_messages_session_seq", plan, StringComparison.Ordinal);
        Assert.DoesNotContain("SCAN messages", plan, StringComparison.Ordinal);
    }

    [Fact]
    public void PruneDeleteSql_SeeksTheSessionSeqIndexInsteadOfScanningMessages()
    {
        var plan = Plan(MessageSql.PruneDelete);

        Assert.Contains("USING INDEX idx_messages_session_seq", plan, StringComparison.Ordinal);
        Assert.DoesNotContain("SCAN messages", plan, StringComparison.Ordinal);
    }

    [Fact]
    public void Schema_HotPathIndexes_ComeFromTheSnapshot()
    {
        using var raw = RawDb.Open(_home.DbPath);
        var names = RawDb.Rows(raw, "SELECT name FROM sqlite_master WHERE type = 'index'").Select(row => row["name"][2..]).ToList();

        foreach (var index in new[] { "idx_messages_pending", "idx_messages_session_seq", "idx_assets_session_state", "idx_messages_claim_id", "idx_agent_messages_pending", "idx_agent_messages_claim_id" })
            Assert.Contains(index, names);
    }

    [GeneratedRegex(@"[$@:][A-Za-z_][A-Za-z0-9_]*")]
    private static partial Regex ParameterPattern();
}

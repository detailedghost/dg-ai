using System.Globalization;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Store;

public sealed class StoreSessionsTests : IDisposable
{
    private const string Token = "legacy-session-token-value";

    private readonly StoreHome _home = new();

    private StoreRig OpenRig() => StoreRig.Open(_home);

    public void Dispose() => _home.Dispose();

    [Fact]
    public void SaveSession_ThenLoad_RoundTripsTheTokenAndKeepsItOutOfTheRow()
    {
        using var rig = OpenRig();
        rig.SaveSession(StoreRig.Session("legacy-1", Token) with { Role = "orchestrator" });

        var loaded = Assert.Single(rig.LoadSessions());

        Assert.Equal("legacy-1", loaded.SessionId);
        Assert.Equal(Token, loaded.Token.Reveal());
        Assert.Equal("claude", loaded.AgentIdentity);
        Assert.Equal("orchestrator", loaded.Role);
        using var raw = RawDb.Open(_home.DbPath);
        var ciphertext = (byte[])RawDb.Scalar(raw, "SELECT token_ciphertext FROM sessions WHERE id = 'legacy-1'")!;
        Assert.DoesNotContain(Token, System.Text.Encoding.UTF8.GetString(ciphertext), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("token_iv")]
    [InlineData("token_tag")]
    public void LoadSessions_RowWithANullTokenIvOrTag_IsSkippedAndTheOthersLoad(string column)
    {
        using var rig = OpenRig();
        rig.SaveSession(StoreRig.Session("good", Token));
        rig.SaveSession(StoreRig.Session("corrupt", Token));
        using (var raw = RawDb.Open(_home.DbPath, readOnly: false))
            RawDb.Run(raw, $"UPDATE sessions SET {column} = NULL WHERE id = 'corrupt'");

        var loaded = Assert.Single(rig.LoadSessions());

        Assert.Equal("good", loaded.SessionId);
        Assert.Equal(Token, loaded.Token.Reveal());
    }

    [Fact]
    public void SaveSession_FriendlyName_SurvivesSaveAndLoad()
    {
        using var rig = OpenRig();
        rig.SaveSession(StoreRig.Session("named") with { FriendlyName = "amber-otter" });
        rig.SaveSession(StoreRig.Session("unnamed"));

        var byId = rig.LoadSessions().ToDictionary(session => session.SessionId, StringComparer.Ordinal);

        Assert.Equal("amber-otter", byId["named"].FriendlyName);
        Assert.Null(byId["unnamed"].FriendlyName);
    }

    [Fact]
    public void SaveSession_LaterSaveWithoutAName_KeepsTheStoredName()
    {
        using var rig = OpenRig();
        rig.SaveSession(StoreRig.Session("named") with { FriendlyName = "amber-otter" });
        rig.SaveSession(StoreRig.Session("named"));

        Assert.Equal("amber-otter", Assert.Single(rig.LoadSessions()).FriendlyName);
    }

    [Fact]
    public void SaveSession_AllOptionalFields_RoundTrip()
    {
        using var rig = OpenRig();
        var record = StoreRig.Session("full") with
        {
            Workset = "w1",
            CliAttached = true,
            CliQuietSince = 11,
            CliDetachedAt = 12,
            ClosedAt = 13,
            LastActivityAt = 2_000,
        };
        rig.SaveSession(record);

        var loaded = Assert.Single(rig.LoadSessions());

        Assert.Equal("w1", loaded.Workset);
        Assert.True(loaded.CliAttached);
        Assert.Equal(11, loaded.CliQuietSince);
        Assert.Equal(12, loaded.CliDetachedAt);
        Assert.Equal(13, loaded.ClosedAt);
        Assert.Equal(2_000, loaded.LastActivityAt);
        Assert.Equal(1_000, loaded.CreatedAt);
    }

    [Fact]
    public void LoadSessions_BareSessionRowsAndArchivedRows_AreSkipped()
    {
        using var rig = OpenRig();
        rig.EnsureSessionRow("bare");
        rig.SaveSession(StoreRig.Session("live"));
        rig.SaveSession(StoreRig.Session("gone"));
        rig.ArchiveSession(StoreRig.Session("gone") with { State = "closed", ClosedAt = 1_500 }, "expired");

        Assert.Equal(new[] { "live" }, rig.LoadSessions().Select(session => session.SessionId).ToArray());
    }

    [Fact]
    public void ArchiveSession_ClearsTheTokenAndWritesTheArchiveRow()
    {
        using var rig = OpenRig();
        rig.SaveSession(StoreRig.Session("a"));

        rig.ArchiveSession(StoreRig.Session("a") with { State = "closed", ClosedAt = 4_000 }, "expired");

        using var raw = RawDb.Open(_home.DbPath);
        var session = RawDb.Rows(raw, "SELECT state, cli_attached, closed_at, token_ciphertext FROM sessions WHERE id = 'a'")[0];
        var archived = RawDb.Rows(raw, "SELECT reason, archived_at, closed_at FROM archived_sessions WHERE id = 'a'")[0];
        Assert.Equal("s:archived", session["state"]);
        Assert.Equal("n:0", session["cli_attached"]);
        Assert.Equal("n:4000", session["closed_at"]);
        Assert.Equal("null", session["token_ciphertext"]);
        Assert.Equal("s:expired", archived["reason"]);
        Assert.Equal("n:4000", archived["archived_at"]);
        Assert.Empty(rig.LoadSessions());
    }

    [Fact]
    public void PruneArchive_ArchiveCapOfZero_DeletesTheSessionAndItsMessageRows()
    {
        using var rig = OpenRig();
        rig.SaveSession(StoreRig.Session("live-1", createdAt: 1_000));
        rig.InsertMessage("live-1", "msg-1", "user", "keep me until the archive is trimmed");
        rig.ArchiveSession(StoreRig.Session("live-1") with { State = "closed", ClosedAt = 1_000 }, "expired");

        var pruned = rig.PruneArchive(DateTimeOffset.FromUnixTimeMilliseconds(1_000), 0, 10_000);

        Assert.Equal(new ArchivePruneCounts(1, 1), pruned);
        Assert.Empty(rig.PeekAll("live-1"));
    }

    [Fact]
    public void PruneArchive_RowsPastTheTtlAndRowsOverTheCap_AreBothRemoved()
    {
        using var rig = OpenRig();
        foreach (var (id, closedAt) in new[] { ("old", 100L), ("mid", 8_000L), ("new", 9_000L) })
        {
            rig.SaveSession(StoreRig.Session(id));
            rig.ArchiveSession(StoreRig.Session(id) with { State = "closed", ClosedAt = closedAt }, "expired");
        }

        var pruned = rig.PruneArchive(DateTimeOffset.FromUnixTimeMilliseconds(10_000), 1, 5_000);

        Assert.Equal(2, pruned.Sessions);
        using var raw = RawDb.Open(_home.DbPath);
        Assert.Equal(new[] { "new" }, RawDb.Rows(raw, "SELECT id FROM archived_sessions").Select(row => row["id"][2..]).ToArray());
    }

    [Fact]
    public void MaintainArchive_WalAtTheThreshold_PrunesAndCheckpointsPassively()
    {
        using var rig = OpenRig();
        rig.SaveSession(StoreRig.Session("a"));
        rig.ArchiveSession(StoreRig.Session("a") with { State = "closed", ClosedAt = 1_000 }, "expired");

        var maintained = rig.Run<ArchivePruned>(new MaintainArchive(DateTimeOffset.FromUnixTimeMilliseconds(1_000), 0, 10_000, 5, 5));

        Assert.Equal(1, maintained.Counts.Sessions);
        Assert.IsType<StoreAcked>(rig.Run(new CheckpointPassive()));
    }

    [Fact]
    public void WalPageCount_AfterWrites_IsTheWalFileLengthOverThePageSize()
    {
        using var rig = OpenRig();
        rig.InsertMessage("s1", "m1", "user", new string('x', 20_000));

        var pages = rig.Run<CountResult>(new WalPageCount()).Count;

        var pageSize = rig.Interpreter.Db.QueryPragma("page_size");
        Assert.True(pages > 0);
        Assert.Equal(new FileInfo(_home.WalPath).Length / pageSize, pages);
    }

    [Fact]
    public void WalPageCount_AfterAWalTruncate_IsZero()
    {
        using var rig = OpenRig();
        rig.InsertMessage("s1", "m1", "user", "body");
        using (var other = RawDb.Open(_home.DbPath, readOnly: false))
            RawDb.Run(other, "PRAGMA wal_checkpoint(TRUNCATE)");

        Assert.Equal(0, rig.Run<CountResult>(new WalPageCount()).Count);
    }

    [Fact]
    public void EnsureSessionRow_NewAndExistingIds_CreatesOnceWithAnIsoStamp()
    {
        using var rig = OpenRig();
        var first = new DateTimeOffset(2026, 5, 6, 7, 8, 9, 123, TimeSpan.Zero);

        rig.EnsureSessionRow("anyone", first);
        rig.EnsureSessionRow("anyone", first.AddDays(1));

        using var raw = RawDb.Open(_home.DbPath);
        var rows = RawDb.Rows(raw, "SELECT created_at FROM sessions WHERE id = 'anyone'");
        Assert.Equal("s:" + first.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture), Assert.Single(rows)["created_at"]);
    }

    [Fact]
    public void Open_FreshHome_CreatesTheSchedulerAndOverwatchSessionRowsAtTheOpenTime()
    {
        using var rig = OpenRig();

        using var raw = RawDb.Open(_home.DbPath);
        var rows = RawDb.Rows(raw, "SELECT id, created_at FROM sessions ORDER BY id");
        var stamp = "s:" + TestStates.Epoch.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
        Assert.Equal(new[] { "s:__overwatch__", "s:__scheduler__" }, rows.Select(row => row["id"]).ToArray());
        Assert.All(rows, row => Assert.Equal(stamp, row["created_at"]));
    }

    [Fact]
    public void InsertMessage_NewSessionWhoseMessageInsertFails_RollsTheSessionRowBackWithIt()
    {
        using var rig = OpenRig();
        rig.InsertMessage("first", "dup-id", "user", "one");

        Assert.ThrowsAny<Exception>(() => rig.InsertMessage("second", "dup-id", "user", "two"));

        using var raw = RawDb.Open(_home.DbPath);
        Assert.Equal(0, RawDb.Count(raw, "SELECT COUNT(*) FROM sessions WHERE id = 'second'"));
        Assert.Equal(1, RawDb.Count(raw, "SELECT COUNT(*) FROM messages"));
    }

    [Fact]
    public void RosterSelect_SecondReadOnlyConnectionWhileTheDaemonHoldsTheFile_ReturnsTheActiveSessions()
    {
        using var rig = OpenRig();
        rig.SaveSession(StoreRig.Session("roster-a") with { Workset = "w" });
        rig.SaveSession(StoreRig.Session("roster-b"));
        rig.ArchiveSession(StoreRig.Session("roster-b") with { State = "closed", ClosedAt = 2_000 }, "expired");
        rig.EnsureSessionRow("roster-bare");

        using var raw = RawDb.Open(_home.DbPath);
        var rows = RawDb.Rows(
            raw,
            "SELECT id, cwd, agent_identity FROM sessions WHERE state = 'active' AND cwd IS NOT NULL AND agent_identity IS NOT NULL"
        );

        var row = Assert.Single(rows);
        Assert.Equal("s:roster-a", row["id"]);
        Assert.Equal("s:/work/app", row["cwd"]);
        Assert.Equal("s:claude", row["agent_identity"]);
        Assert.Equal("s:wal", RawDb.Rows(raw, "PRAGMA journal_mode")[0]["journal_mode"]);
    }

    [Fact]
    public async Task PruneArchive_TwoProcessesOnTheSameDatabase_DeleteEachArchivedRowOnce()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the child launcher uses the setsid word");
        using (var rig = OpenRig())
        {
            foreach (var id in new[] { "a", "b", "c" })
            {
                rig.SaveSession(StoreRig.Session(id, createdAt: 5_000));
                rig.InsertMessage(id, $"msg-{id}", "user", $"body {id}");
                rig.ArchiveSession(StoreRig.Session(id, createdAt: 5_000) with { State = "closed", ClosedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - 20_000 }, "expired");
            }
        }
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
        var gate = Directory.CreateTempSubdirectory("dg-store-gate-").FullName;
        try
        {
            var left = Task.Run(() => StoreChildMode.Spawn(_home, "prune", "left", null, gate), TestContext.Current.CancellationToken);
            var right = Task.Run(() => StoreChildMode.Spawn(_home, "prune", "right", null, gate), TestContext.Current.CancellationToken);
            SpinWait.SpinUntil(() => File.Exists(Path.Combine(gate, "ready-left")) && File.Exists(Path.Combine(gate, "ready-right")), TimeSpan.FromSeconds(60));
            File.WriteAllText(Path.Combine(gate, "go"), "go");
            var results = await Task.WhenAll(left, right);

            Assert.All(results, result => Assert.Equal(0, result.Status));
            var counts = results
                .Select(result => System.Text.Encoding.UTF8.GetString(result.Stdout.Span).Split(' '))
                .Select(parts => (Sessions: int.Parse(parts[0], CultureInfo.InvariantCulture), Messages: int.Parse(parts[1], CultureInfo.InvariantCulture)))
                .ToList();
            Assert.Equal(3, counts.Sum(count => count.Sessions));
            Assert.Equal(3, counts.Sum(count => count.Messages));
        }
        finally
        {
            Directory.Delete(gate, recursive: true);
        }
        using var check = OpenRig();
        Assert.Empty(check.LoadSessions());
        Assert.Empty(check.PeekAll("a"));
    }
}

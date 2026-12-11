using System.Globalization;
using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Store;

public sealed class StoreMessagesTests : IDisposable
{
    private const string Session = "session-claims-1";

    private static readonly JsValue HistoryCases = FixtureJson.Load("db", "history-tail.json");

    private readonly StoreHome _home;

    public StoreMessagesTests() => _home = new StoreHome(env => env["DG_CLAIM_LEASE_MS"] = LeaseMs.ToString(CultureInfo.InvariantCulture));

    private static int LeaseMs => 200;

    public static TheoryData<string> HistoryCaseNames => new(HistoryCases.List("cases").Select(row => row.Text("name")));

    public void Dispose() => _home.Dispose();

    private StoreRig OpenRig(ManualTimeProvider? time = null) => StoreRig.Open(_home, time: time);

    private static bool FileHolds(string path, string needle)
    {
        if (!File.Exists(path))
            return false;
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        using var memory = new MemoryStream();
        stream.CopyTo(memory);
        return memory.GetBuffer().AsSpan(0, (int)memory.Length).IndexOf(Encoding.UTF8.GetBytes(needle)) >= 0;
    }

    [Fact]
    public void ClaimNext_TwoClaimsBeforeAnAck_GetDifferentRowsInSeqOrder()
    {
        using var rig = OpenRig();
        rig.InsertMessage(Session, "m1", "user", "first");
        rig.InsertMessage(Session, "m2", "user", "second");

        var first = rig.ClaimNext(Session);
        var second = rig.ClaimNext(Session);

        Assert.Equal("m1", first?.Id);
        Assert.Equal("m2", second?.Id);
        Assert.NotEqual(first?.ClaimId, second?.ClaimId);
        Assert.Equal("first", first?.Body);
        Assert.Equal(Session, first?.SessionId);
    }

    [Fact]
    public void ClaimNext_EveryMessageClaimed_ReturnsNone()
    {
        using var rig = OpenRig();
        rig.InsertMessage(Session, "only", "user", "solo");

        rig.ClaimNext(Session);

        Assert.Null(rig.ClaimNext(Session));
    }

    [Fact]
    public void Ack_WrongClaimId_DoesNotAckAndTheRightOneDoes()
    {
        using var rig = OpenRig();
        rig.InsertMessage(Session, "m1", "user", "first");
        var claim = rig.ClaimNext(Session)!;

        Assert.False(rig.Ack(Session, "not-the-real-claim-id"));
        Assert.True(rig.Ack(Session, claim.ClaimId));
        Assert.False(rig.Ack(Session, claim.ClaimId));
    }

    [Fact]
    public void ClaimNext_AfterAnAck_ExposesTheNextUnclaimedMessage()
    {
        using var rig = OpenRig();
        rig.InsertMessage(Session, "m1", "user", "first");
        rig.InsertMessage(Session, "m2", "user", "second");

        rig.Ack(Session, rig.ClaimNext(Session)!.ClaimId);

        Assert.Equal("m2", rig.ClaimNext(Session)?.Id);
    }

    [Fact]
    public void ClaimNext_ClaimOlderThanTheLease_IsClaimedAgainAndTheOldClaimIdNoLongerAcks()
    {
        var time = new ManualTimeProvider(TestStates.Epoch);
        using var rig = OpenRig(time);
        rig.InsertMessage(Session, "m1", "user", "first");
        var claimed = rig.ClaimNext(Session, time.GetUtcNow())!;

        Assert.Null(rig.ClaimNext(Session, time.GetUtcNow().AddMilliseconds(LeaseMs - 1)));
        var reclaimed = rig.ClaimNext(Session, time.GetUtcNow().AddMilliseconds(LeaseMs * 4));

        Assert.Equal("m1", reclaimed?.Id);
        Assert.False(rig.Ack(Session, claimed.ClaimId, time.GetUtcNow().AddMilliseconds(LeaseMs * 4)));
        Assert.True(rig.Ack(Session, reclaimed!.ClaimId, time.GetUtcNow().AddMilliseconds(LeaseMs * 4)));
    }

    [Fact]
    public void ClaimNext_AgentAuthoredRow_IsNeverClaimed()
    {
        using var rig = OpenRig();
        rig.InsertMessage(Session, "human-1", "user", "question");
        rig.Ack(Session, rig.ClaimNext(Session)!.ClaimId);

        rig.InsertMessage(Session, "agent-1", "agent", "answer");

        Assert.Null(rig.ClaimNext(Session));
        Assert.Equal(new[] { "human-1", "agent-1" }, rig.PeekAll(Session).Select(message => message.Id));
    }

    [Fact]
    public void ClaimNext_RowThatDoesNotDecrypt_IsDroppedFromTheQueue()
    {
        using var rig = OpenRig();
        rig.InsertMessage(Session, "bad", "user", "body");
        rig.InsertMessage(Session, "good", "user", "next");
        using (var raw = RawDb.Open(_home.DbPath, readOnly: false))
            RawDb.Run(raw, "UPDATE messages SET body_tag = zeroblob(16) WHERE id = 'bad'");

        var claimed = rig.ClaimNext(Session);

        Assert.Null(claimed);
        Assert.Equal("good", rig.ClaimNext(Session)?.Id);
        using var check = RawDb.Open(_home.DbPath);
        Assert.NotEqual(0, RawDb.Count(check, "SELECT COUNT(*) FROM messages WHERE id = 'bad' AND delivered_at IS NOT NULL"));
    }

    [Fact]
    public void PeekAll_MixedClaimStates_ReturnsEveryMessageInSeqOrderDecrypted()
    {
        using var rig = OpenRig();
        rig.InsertMessage(Session, "m1", "user", "alpha");
        rig.InsertMessage(Session, "m2", "agent", "beta", attachmentId: "att-1", subagentName: "reviewer");
        rig.InsertMessage(Session, "m3", "user", "gamma");
        rig.Ack(Session, rig.ClaimNext(Session)!.ClaimId);
        rig.ClaimNext(Session);

        var all = rig.PeekAll(Session);

        Assert.Equal(new[] { "alpha", "beta", "gamma" }, all.Select(message => message.Body));
        Assert.Equal(new[] { "m1", "m2", "m3" }, all.Select(message => message.Id));
        Assert.True(all[1].Seq > all[0].Seq);
        Assert.Equal("user", all[0].Role);
        Assert.Null(all[0].AttachmentId);
        Assert.Equal("att-1", all[1].AttachmentId);
        Assert.Equal("reviewer", all[1].SubagentName);
        Assert.True(DateTimeOffset.TryParse(all[0].CreatedAt, CultureInfo.InvariantCulture, out _));
    }

    [Fact]
    public void PeekTail_Limit_ReturnsTheLastRowsInAscendingSeqOrderMatchingPeekAll()
    {
        using var rig = OpenRig();
        for (var i = 0; i < 20; i++)
            rig.InsertMessage("tail", $"msg-{i}", "user", $"body-{i}");

        var tail = rig.PeekTail("tail", 5);

        Assert.Equal(rig.PeekAll("tail").TakeLast(5), tail);
        Assert.Equal(new[] { "msg-15", "msg-16", "msg-17", "msg-18", "msg-19" }, tail.Select(message => message.Id));
        Assert.Equal(rig.PeekAll("tail"), rig.PeekTail("tail", 1000));
    }

    [Theory]
    [MemberData(nameof(HistoryCaseNames))]
    public void PeekTailForHistory_BunCase_KeepsTheRowsFitHistoryPageKept(string name)
    {
        var row = HistoryCases.List("cases").Single(candidate => candidate.Text("name") == name);
        using var rig = OpenRig();
        var lengths = row.List("lengths").Select(item => (int)item.AsNumber()).ToList();
        var roles = row.List("roles").Select(item => item.AsString()).ToList();
        for (var i = 0; i < lengths.Count; i++)
            rig.InsertMessage(name, $"{name}-{i}", roles[i], new string('x', lengths[i]));
        var expected = row.List("expectedIds").Select(item => item.AsString()).ToList();
        var before = rig.Interpreter.DecryptCount;

        var kept = rig.PeekTailForHistory(name, (int)row.Long("overheadBytes"), (int)row.Long("maxRows"));

        Assert.Equal(expected, kept.Select(message => message.Id));
        Assert.NotEmpty(kept);
        Assert.True(kept.Count < lengths.Count);
        if (row.Flag("countsDecrypts"))
            Assert.Equal(expected.Count + 1, rig.Interpreter.DecryptCount - before);
    }

    [Fact]
    public void PruneMessages_OverTheCap_KeepsExactlyTheNewestRowsInOrder()
    {
        using var rig = OpenRig();
        const int cap = 20;
        const int overflow = 5;
        for (var i = 0; i < cap + overflow; i++)
            rig.InsertMessage("retention", $"msg-{i}", "agent", $"body-{i}");

        var removed = rig.PruneMessages(cap);

        var all = rig.PeekAll("retention");
        Assert.Equal(overflow, removed);
        Assert.Equal(cap, all.Count);
        Assert.Equal(Enumerable.Range(overflow, cap).Select(i => $"msg-{i}"), all.Select(message => message.Id));
        Assert.Equal(all, rig.PeekTail("retention", cap));
    }

    [Fact]
    public void PruneMessages_ShippedCap_RemovesNothingFromASmallSession()
    {
        using var rig = OpenRig();
        for (var i = 0; i < 50; i++)
            rig.InsertMessage("retention", $"msg-{i}", i % 2 == 0 ? "user" : "agent", $"body-{i}");

        Assert.Equal(0, rig.PruneMessages(StoreLimits.MessageRetentionRowLimit));
        Assert.Equal(50, rig.PeekAll("retention").Count);
    }

    [Fact]
    public void PruneMessages_UnclaimedUserMessageOverTheCap_IsNeverDropped()
    {
        using var rig = OpenRig();
        rig.InsertMessage("retention", "old-unclaimed", "user", "never claimed");
        for (var i = 0; i < 30; i++)
            rig.InsertMessage("retention", $"filler-{i}", "agent", $"filler-{i}");

        var removed = rig.PruneMessages(20);

        var all = rig.PeekAll("retention");
        Assert.Equal(10, removed);
        Assert.Equal("old-unclaimed", all[0].Id);
        Assert.Equal("old-unclaimed", rig.ClaimNext("retention")?.Id);
    }

    [Fact]
    public void PruneMessages_ShippedCapPlusOneUnclaimedRow_RemovesNothing()
    {
        using var rig = OpenRig();
        rig.InsertMessage("retention", "old-unclaimed", "user", "never claimed");
        for (var i = 0; i < StoreLimits.MessageRetentionRowLimit; i++)
            rig.InsertMessage("retention", $"filler-{i}", "agent", $"filler-{i}");

        var removed = rig.PruneMessages(StoreLimits.MessageRetentionRowLimit);

        Assert.Equal(0, removed);
        Assert.Equal(StoreLimits.MessageRetentionRowLimit + 1, rig.PeekAll("retention").Count);
        Assert.Equal("old-unclaimed", rig.ClaimNext("retention")?.Id);
    }

    [Fact]
    public void PruneMessages_RowsRemoved_LeavesSecureDeleteOnAndTheWalAtLengthZero()
    {
        using var rig = OpenRig();
        for (var i = 0; i < 10; i++)
            rig.InsertMessage("retention", $"msg-{i}", "agent", $"needle-{i}");

        var removed = rig.PruneMessages(3);

        Assert.Equal(7, removed);
        Assert.Equal(1, rig.Interpreter.Db.QueryPragma("secure_delete"));
        Assert.Equal(0, new FileInfo(_home.WalPath).Length);
    }

    [Fact]
    public void RecoverStaleClaims_OneClaimInFlight_ClearsItAndReportsOne()
    {
        using (var first = OpenRig())
        {
            first.InsertMessage(Session, "message-1", "user", "hello");
            Assert.NotNull(first.ClaimNext(Session));
        }
        using var restarted = OpenRig();

        Assert.Null(restarted.ClaimNext(Session));
        Assert.Equal(1, restarted.RecoverStaleClaims());
        Assert.Equal("message-1", restarted.ClaimNext(Session)?.Id);
    }

    [Fact]
    public void ClaimNext_SecondOpenerOnTheSameDatabase_LeavesALiveClaimAlone()
    {
        string claimId;
        using (var first = OpenRig())
        {
            first.InsertMessage(Session, "message-1", "user", "hello");
            claimId = first.ClaimNext(Session)!.ClaimId;
        }
        using var second = OpenRig();

        Assert.Null(second.ClaimNext(Session));
        Assert.True(second.Ack(Session, claimId));
    }

    [Fact]
    public void RecoverStaleClaims_NothingInFlight_ReportsZero()
    {
        using var rig = OpenRig();
        rig.InsertMessage(Session, "message-1", "user", "hello");
        rig.Ack(Session, rig.ClaimNext(Session)!.ClaimId);

        Assert.Equal(0, rig.RecoverStaleClaims());
    }

    [Fact]
    public void RecoverStaleClaims_ClaimedAgentMessageRow_IsClearedToo()
    {
        using var rig = OpenRig();
        rig.EnsureSessionRow("sender");
        using (var raw = RawDb.Open(_home.DbPath, readOnly: false))
        {
            RawDb.Run(
                raw,
                "INSERT INTO agent_messages (id, sender_session_id, sender_identity, recipient_identity, created_at, body_ciphertext, body_iv, body_tag, claim_id, claimed_at) "
                    + "VALUES ('a1', 'sender', 'one', 'two', '2026-01-01T00:00:00.000Z', x'00', x'00', x'00', 'claim', 1)"
            );
        }

        Assert.Equal(1, rig.RecoverStaleClaims());

        using var check = RawDb.Open(_home.DbPath);
        Assert.Equal(1, RawDb.Count(check, "SELECT COUNT(*) FROM agent_messages WHERE claim_id IS NULL AND claimed_at IS NULL"));
    }

    [Fact]
    public void InsertMessage_SixtyFourInARow_EachResultCarriesTheWakeKeyWithNoCap()
    {
        using var rig = OpenRig();

        var results = Enumerable.Range(0, 64).Select(i => rig.InsertMessage(Session, $"wake-{i}", "user", "hi")).ToList();

        Assert.All(results, result => Assert.Equal(Session, result.SessionId));
        Assert.Equal(64, results.Select(result => result.Seq).Distinct().Count());
    }

    [Fact]
    public void InsertMessage_Body_StaysOutOfTheDbFileAndItsWalSidecar()
    {
        const string needle = "NEEDLE-MESSAGE-BODY-7f3a9c";
        var rig = OpenRig();

        rig.InsertMessage("scan", "msg-1", "user", $"hello there {needle} end");

        Assert.False(FileHolds(_home.WalPath, needle));
        rig.Dispose();
        Assert.False(FileHolds(_home.DbPath, needle));
        Assert.False(FileHolds(_home.WalPath, needle));
    }

    [Fact]
    public void InsertMessage_SessionIdAndSeq_StayQueryableInPlaintextOnARawConnection()
    {
        using var rig = OpenRig();
        var first = rig.InsertMessage("query-1", "msg-a", "user", "first");
        var second = rig.InsertMessage("query-1", "msg-b", "agent", "second");

        using var raw = RawDb.Open(_home.DbPath);
        var rows = RawDb.Rows(raw, "SELECT session_id, seq FROM messages WHERE session_id = 'query-1' ORDER BY seq");

        Assert.Equal(2, rows.Count);
        Assert.Equal("n:" + first.Seq, rows[0]["seq"]);
        Assert.Equal("n:" + second.Seq, rows[1]["seq"]);
        Assert.All(rows, row => Assert.Equal("s:query-1", row["session_id"]));
    }

    [Fact]
    public void InsertMessage_SecondProcessHoldingTheWriteLock_WaitsTheDeadlineThenFailsWithTheLockedText()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the child launcher uses the setsid word");
        using var rig = StoreRig.Open(_home, tweak: seams => seams with { BusyTimeoutMs = 1000 });
        using var holder = ChildLock.Hold(_home.DbPath, "BEGIN IMMEDIATE");
        var started = System.Diagnostics.Stopwatch.GetTimestamp();

        var thrown = Assert.ThrowsAny<Exception>(() => rig.InsertMessage("busy", "m1", "user", "body"));

        var elapsed = System.Diagnostics.Stopwatch.GetElapsedTime(started);
        Assert.Contains("database is locked", thrown.Message, StringComparison.Ordinal);
        Assert.True(elapsed >= TimeSpan.FromMilliseconds(900), $"failed after {elapsed.TotalMilliseconds} ms");
        Assert.True(elapsed < TimeSpan.FromMilliseconds(1800), $"failed after {elapsed.TotalMilliseconds} ms");
        holder.Release();
        Assert.Empty(rig.PeekAll("busy"));
    }
}

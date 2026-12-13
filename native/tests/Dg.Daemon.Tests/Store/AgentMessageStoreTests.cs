using System.Globalization;
using System.Text;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Store;

public sealed class AgentMessageStoreTests : IDisposable
{
    private const int LeaseMs = 200;
    private readonly StoreHome _home;

    public AgentMessageStoreTests() => _home = new StoreHome(env => env["DG_CLAIM_LEASE_MS"] = LeaseMs.ToString(CultureInfo.InvariantCulture));

    public void Dispose() => _home.Dispose();

    private StoreRig OpenRig(ManualTimeProvider? time = null) => StoreRig.Open(_home, time: time);

    private long Count(string sql)
    {
        using var raw = RawDb.Open(_home.DbPath);
        return RawDb.Count(raw, sql);
    }

    [Fact]
    public void InsertAgentMessage_ThenClaim_ReturnsTheRowWithFromToBodyAndTheInsertTime()
    {
        using var rig = OpenRig();
        var inserted = rig.InsertAgentMessage("s-a", "alpha", "beta", "am-1", "héllo");

        var claimed = rig.ClaimNextAgentMessage("beta", "s-b");

        Assert.NotNull(claimed);
        Assert.Equal(inserted.Seq, claimed.Seq);
        Assert.Equal("am-1", claimed.Id);
        Assert.Equal("alpha", claimed.From);
        Assert.Equal("beta", claimed.To);
        Assert.Equal("héllo", claimed.Body);
        Assert.False(string.IsNullOrEmpty(claimed.ClaimId));
        Assert.Equal(rig.Now.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture), claimed.CreatedAt);
    }

    [Fact]
    public void InsertAgentMessage_SenderHasNoSessionRow_CreatesOneInTheSameTransaction()
    {
        using var rig = OpenRig();

        rig.InsertAgentMessage("fresh-sender", "alpha", "beta", "am-2", "hi");

        Assert.Equal(1, Count("SELECT COUNT(*) FROM sessions WHERE id = 'fresh-sender'"));
    }

    [Fact]
    public void InsertAgentMessage_AndInsertMessage_PostNothingToTheRuntimeChannel()
    {
        using var rig = OpenRig();

        rig.InsertAgentMessage("s-a", "alpha", "beta", "am-3", "hi");
        rig.InsertMessage("s-a", "m-1", "agent", "page text");

        Assert.Empty(rig.Posted.OfType<MessageStored>());
    }

    [Fact]
    public void InsertAgentMessage_BodyIsEncryptedAtRest()
    {
        using var rig = OpenRig();
        rig.InsertAgentMessage("s-a", "alpha", "beta", "am-4", "plain secret words");

        using var raw = RawDb.Open(_home.DbPath);
        var stored = (byte[])RawDb.Scalar(raw, "SELECT body_ciphertext FROM agent_messages WHERE id = 'am-4'")!;

        Assert.Equal(Encoding.UTF8.GetByteCount("plain secret words"), stored.Length);
        Assert.DoesNotContain("plain secret words", Encoding.UTF8.GetString(stored), StringComparison.Ordinal);
    }

    [Fact]
    public void ClaimNextAgentMessage_SenderSession_NeverClaimsItsOwnMessage()
    {
        using var rig = OpenRig();
        rig.InsertAgentMessage("s-a", "alpha", "alpha", "am-5", "to myself");

        Assert.Null(rig.ClaimNextAgentMessage("alpha", "s-a"));
        Assert.NotNull(rig.ClaimNextAgentMessage("alpha", "s-other"));
    }

    [Fact]
    public void ClaimNextAgentMessage_OtherIdentity_ClaimsNothing()
    {
        using var rig = OpenRig();
        rig.InsertAgentMessage("s-a", "alpha", "beta", "am-6", "for beta");

        Assert.Null(rig.ClaimNextAgentMessage("gamma", "s-g"));
    }

    [Fact]
    public void ClaimNextAgentMessage_TwoRows_GoInSeqOrderAndAClaimedRowWaitsForItsLease()
    {
        var clock = new ManualTimeProvider(TestStates.Epoch);
        using var rig = OpenRig(clock);
        rig.InsertAgentMessage("s-a", "alpha", "beta", "first", "1");
        rig.InsertAgentMessage("s-a", "alpha", "beta", "second", "2");

        var one = rig.ClaimNextAgentMessage("beta", "s-b");
        var two = rig.ClaimNextAgentMessage("beta", "s-b");
        var none = rig.ClaimNextAgentMessage("beta", "s-b");
        clock.Advance(TimeSpan.FromMilliseconds(LeaseMs + 1));
        var again = rig.ClaimNextAgentMessage("beta", "s-b", rig.Now);

        Assert.Equal(["first", "second"], [one?.Id, two?.Id]);
        Assert.Null(none);
        Assert.Equal("first", again?.Id);
        Assert.NotEqual(one?.ClaimId, again?.ClaimId);
    }

    [Fact]
    public void AckAgentMessage_MatchingClaim_MarksItDeliveredOnceAndOnlyForThatIdentity()
    {
        using var rig = OpenRig();
        rig.InsertAgentMessage("s-a", "alpha", "beta", "am-7", "ack me");
        var claimed = rig.ClaimNextAgentMessage("beta", "s-b")!;

        Assert.False(rig.AckAgentMessage("gamma", claimed.ClaimId));
        Assert.False(rig.AckAgentMessage("beta", "wrong-claim"));
        Assert.True(rig.AckAgentMessage("beta", claimed.ClaimId));
        Assert.False(rig.AckAgentMessage("beta", claimed.ClaimId));
        Assert.Equal(1, Count("SELECT COUNT(*) FROM agent_messages WHERE delivered_at IS NOT NULL"));
    }

    [Fact]
    public void ClaimNextAgentMessage_AckedRow_IsNeverClaimedAgain()
    {
        var clock = new ManualTimeProvider(TestStates.Epoch);
        using var rig = OpenRig(clock);
        rig.InsertAgentMessage("s-a", "alpha", "beta", "am-8", "done");
        rig.AckAgentMessage("beta", rig.ClaimNextAgentMessage("beta", "s-b")!.ClaimId);
        clock.Advance(TimeSpan.FromMinutes(5));

        Assert.Null(rig.ClaimNextAgentMessage("beta", "s-b", rig.Now));
    }

    [Fact]
    public void RecoverStaleClaims_ClaimedButUnackedRowsOfBothTables_AreClaimableAgainAtOnce()
    {
        using var rig = OpenRig();
        rig.InsertAgentMessage("s-a", "alpha", "beta", "am-9", "agent row");
        rig.InsertMessage("s-b", "m-9", "user", "human row");
        var agent = rig.ClaimNextAgentMessage("beta", "s-b")!;
        var human = rig.ClaimNext("s-b")!;

        var recovered = rig.RecoverStaleClaims();

        Assert.Equal(2, recovered);
        Assert.Equal(agent.Id, rig.ClaimNextAgentMessage("beta", "s-b")?.Id);
        Assert.Equal(human.Id, rig.ClaimNext("s-b")?.Id);
    }

    [Fact]
    public void ClaimNextAgentMessage_RowThatDoesNotDecrypt_IsDroppedFromTheQueue()
    {
        using var rig = OpenRig();
        rig.InsertAgentMessage("s-a", "alpha", "beta", "bad", "body");
        rig.InsertAgentMessage("s-a", "alpha", "beta", "good", "next");
        using (var raw = RawDb.Open(_home.DbPath, readOnly: false))
            RawDb.Run(raw, "UPDATE agent_messages SET recipient_identity = 'beta', sender_identity = 'mallory' WHERE id = 'bad'");

        Assert.Null(rig.ClaimNextAgentMessage("beta", "s-b"));
        Assert.Equal("good", rig.ClaimNextAgentMessage("beta", "s-b")?.Id);
        Assert.Equal(1, Count("SELECT COUNT(*) FROM agent_messages WHERE id = 'bad' AND delivered_at IS NOT NULL"));
    }

    [Fact]
    public void PruneAgentMessages_RowsOlderThanSevenDays_AreDeletedAndTheCutoffRowStays()
    {
        using var rig = OpenRig();
        var now = TestStates.Epoch.AddDays(30);
        rig.InsertAgentMessage("s-a", "alpha", "beta", "old", "x", now.AddDays(-7).AddMilliseconds(-1));
        rig.InsertAgentMessage("s-a", "alpha", "beta", "edge", "x", now.AddDays(-7));
        rig.InsertAgentMessage("s-a", "alpha", "beta", "new", "x", now.AddDays(-1));

        var removed = rig.PruneAgentMessages(now);

        Assert.Equal(1, removed);
        Assert.Equal(2, Count("SELECT COUNT(*) FROM agent_messages"));
        Assert.Equal(0, Count("SELECT COUNT(*) FROM agent_messages WHERE id = 'old'"));
    }
}

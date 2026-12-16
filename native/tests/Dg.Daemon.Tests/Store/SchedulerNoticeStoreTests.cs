using Dg.Daemon.Jobs;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Store;

public sealed class SchedulerNoticeStoreTests : IDisposable
{
    private readonly StoreHome _home = new();

    public void Dispose() => _home.Dispose();

    [Fact]
    public void InsertSchedulerNotice_InsertsOneAgentMessageFromTheSchedulerSession()
    {
        using var rig = StoreRig.Open(_home);
        var body = JobNotify.Body("nightly", ["a new thing"]);

        rig.Run<AgentMessageInserted>(new InsertSchedulerNotice("nightly", "me", body, rig.Now));

        using var raw = RawDb.Open(_home.DbPath);
        Assert.Equal(1, RawDb.Count(raw, "SELECT COUNT(*) FROM agent_messages WHERE sender_session_id = '__scheduler__' AND sender_identity = 'job:nightly' AND recipient_identity = 'me'"));
        Assert.Equal(body, rig.ClaimNextAgentMessage("me", "s-me")!.Body);
    }
}

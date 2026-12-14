using Dg.Daemon.Credentials;
using Dg.Daemon.Relay;

namespace Dg.Daemon.Tests.Relay;

public sealed class RelayCompletionKeyTests
{
    private const string Result = "cli-pw-ext-result";

    private static readonly PendingExec[] Running =
    [
        new("e-1", 77, "credentials-exec:1") { SendKey = -1 },
        new("e-2", 78, "credentials-exec:2") { SendKey = -2 },
        new("e-3", 79, "credentials-exec:3") { SendKey = -3 },
    ];

    private static RelayRig RigWithRunningExecs() =>
        new(configure: state => state with { Credentials = state.Credentials with { Execs = [.. Running], NextTicket = 4 } });

    private static long BrowserRequestKey(RelayRig rig, long extension) =>
        Assert.Single(rig.Rig.Effects.OfType<SendFrame>(), send => send.SocketId == extension && send.CompletionKey is not null).CompletionKey!.Value;

    [Fact]
    public void BrowserRequestKeys_NeverEqualTheSendKeyOfARunningExec()
    {
        using var rig = RigWithRunningExecs();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.Post(cli, RelayRig.PwRequest("r-1"));
        rig.Post(cli, RelayRig.PwRequest("r-2"));

        var keys = rig.Rig.Effects.OfType<SendFrame>().Where(send => send.SocketId == extension && send.CompletionKey is not null).Select(send => send.CompletionKey!.Value).ToList();
        Assert.Equal(2, keys.Count);
        Assert.All(keys, key => Assert.Null(rig.State.Credentials.FindSender(key)));
        Assert.All(Running, exec => Assert.DoesNotContain(exec.SendKey, keys));
    }

    [Fact]
    public void SendCompleted_ForARelayKey_LeavesCredentialsStateAndEffectsUnchanged()
    {
        using var rig = RigWithRunningExecs();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        var key = BrowserRequestKey(rig, extension);
        var before = rig.State.Credentials;
        rig.Rig.Clear();

        rig.Rig.Send(new SendCompleted(key));

        Assert.Same(before, rig.State.Credentials);
        Assert.Empty(rig.Rig.Effects.OfType<AckChildOutput>());
    }

    [Fact]
    public void SendCompleted_ForAnExecKey_DoesNotSettleOrDisturbAPendingRelayRequest()
    {
        using var rig = RigWithRunningExecs();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        rig.Rig.Clear();

        rig.Rig.Send(new SendCompleted(Running[0].SendKey));
        rig.Rig.Send(new SendFailed(Running[0].SendKey));

        Assert.Single(rig.State.Relay.Of(RelayFeatureId.PwExt).Pending);
        Assert.Empty(rig.Sent(cli, Result));
    }
}

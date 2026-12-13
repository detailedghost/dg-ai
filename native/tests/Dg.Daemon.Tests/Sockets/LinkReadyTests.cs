using System.Text.Json.Nodes;

namespace Dg.Daemon.Tests.Sockets;

public sealed class LinkReadyTests
{
    private static readonly JsonObject LinkReady = new() { ["type"] = "link-ready" };
    private static readonly JsonObject LinkPing = new() { ["type"] = "link-ping" };

    [Fact]
    public void LinkReady_FromAnExtensionPeer_SendsOneSessionAdoptForEachActiveSessionInOrder()
    {
        using var rig = new SocketRig();
        var a = rig.Rig.StartSession("/work/repo");
        var b = rig.Rig.StartSession("/work/other");
        var extension = rig.Open();

        rig.Frame(extension, LinkReady);

        var adopts = rig.Sent(extension);
        Assert.Equal(["session-adopt", "session-adopt"], adopts.Select(frame => frame.GetProperty("type").GetString()));
        var bootstraps = adopts.Select(frame => frame.GetProperty("bootstrap")).ToList();
        Assert.Equal([a.SessionId, b.SessionId], bootstraps.Select(bootstrap => bootstrap.GetProperty("sessionId").GetString()));
        Assert.Equal(a.Token.Reveal(), bootstraps[0].GetProperty("token").GetString());
        Assert.Equal(
            ["port", "sessionId", "token", "agentIdentity", "friendlyName", "daemonId", "groupKey", "groupLabel"],
            bootstraps[0].EnumerateObject().Select(property => property.Name)
        );
        Assert.Equal(rig.State.Identity.DaemonId, bootstraps[0].GetProperty("daemonId").GetString());
        Assert.Equal(rig.Rig.Port, bootstraps[0].GetProperty("port").GetInt32());
    }

    [Fact]
    public void LinkReady_SessionAdoptCarriesTheGroupKeyAndLabelOfTheFolderAndAgent()
    {
        using var rig = new SocketRig();
        var cwd = Directory.CreateTempSubdirectory("dg-link-").FullName;
        var session = rig.Rig.StartSession(cwd);
        var extension = rig.Open();

        rig.Frame(extension, LinkReady);

        var bootstrap = rig.Sent(extension).Single().GetProperty("bootstrap");
        Assert.Equal(WsBinding.GroupKey(cwd, session.AgentIdentity), bootstrap.GetProperty("groupKey").GetString());
        Assert.Equal(WsBinding.GroupLabel(cwd, session.FriendlyName), bootstrap.GetProperty("groupLabel").GetString());
        Directory.Delete(cwd);
    }

    [Fact]
    public void LinkReady_FromALocalPage_SendsNothing()
    {
        using var rig = new SocketRig();
        rig.Rig.StartSession();
        var page = rig.Open(origin: rig.Rig.LocalOrigin, localPage: true);

        rig.Frame(page, LinkReady);

        Assert.Empty(rig.Sent(page));
        Assert.Empty(rig.Closes(page));
    }

    [Fact]
    public void LinkReady_FromASocketWhoseOriginIsNotThePin_SendsNothing()
    {
        using var rig = new SocketRig(pinned: "moz-extension://pinned");
        rig.Rig.StartSession();
        var stale = rig.Open(origin: "moz-extension://old");

        rig.Frame(stale, LinkReady);

        Assert.Empty(rig.Sent(stale));
    }

    [Fact]
    public void LinkPing_AnswersNothingForAnyPeer()
    {
        using var rig = new SocketRig();
        rig.Rig.StartSession();
        var extension = rig.Open();
        var page = rig.Open(origin: rig.Rig.LocalOrigin, localPage: true);

        rig.Frame(extension, LinkPing);
        rig.Frame(page, LinkPing);

        Assert.Empty(rig.Sent(extension));
        Assert.Empty(rig.Sent(page));
    }

    [Fact]
    public void LinkReady_BeforeAnyConnectHandshake_StillAdoptsBecauseThereIsNoGate()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var extension = rig.Open();

        rig.Frame(extension, LinkReady);

        Assert.Equal(session.SessionId, rig.Sent(extension).Single().GetProperty("bootstrap").GetProperty("sessionId").GetString());
        Assert.Empty(rig.State.Sockets.Get(extension)!.Capabilities);
    }

    [Fact]
    public void ChatFrame_BeforeLinkReadyAndConnect_IsRefusedAsNotAuthorizedAndCountsAsInvalid()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var extension = rig.Open();

        rig.Frame(extension, SocketRig.Chat("user-message", session, new JsonObject { ["messageId"] = "m-1", ["body"] = "hi" }));

        var error = Assert.Single(rig.Sent(extension));
        Assert.Equal("error", error.GetProperty("type").GetString());
        Assert.Equal($"session {session.SessionId} is not authorized for this frame", error.GetProperty("message").GetString());
        Assert.Equal(session.SessionId, error.GetProperty("sessionId").GetString());
        Assert.Equal(1, rig.State.Sockets.Get(extension)!.InvalidFrames);
    }

    [Fact]
    public void LinkFrame_WithAnUnknownLinkType_AnswersTheValidatorErrorOnTheTransportSessionAndCountsInvalid()
    {
        using var rig = new SocketRig();
        var extension = rig.Open();

        rig.Frame(extension, new JsonObject { ["type"] = "link-nope" });

        Assert.Equal(1, rig.State.Sockets.Get(extension)!.InvalidFrames);
        var error = Assert.Single(rig.Sent(extension));
        Assert.Equal("transport-error", error.GetProperty("sessionId").GetString());
    }

    [Fact]
    public void LinkReady_ToAnExtensionPeerThatAlsoHoldsACapability_ReachesItOnce()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var extension = rig.OpenExtension(session);
        var before = rig.Sent(extension).Count;

        rig.Frame(extension, LinkReady);

        Assert.Equal(before + 1, rig.Sent(extension).Count);
        Assert.Equal("session-adopt", rig.Sent(extension)[^1].GetProperty("type").GetString());
        Assert.Single(rig.State.Sockets.Get(extension)!.Capabilities);
    }
}

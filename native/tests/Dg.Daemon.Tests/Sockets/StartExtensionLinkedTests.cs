using System.Text.Json;

namespace Dg.Daemon.Tests.Sockets;

public sealed class StartExtensionLinkedTests
{
    private static JsonElement Start(SocketRig rig) => rig.Rig.Json("/start", $$"""{"cwd":"{{SessionRig.Cwd}}"}""");

    [Fact]
    public void Start_WithNoSocketOpen_ReportsExtensionLinkedFalse()
    {
        using var rig = new SocketRig();

        Assert.False(Start(rig).GetProperty("extensionLinked").GetBoolean());
    }

    [Fact]
    public void Start_WithOnlyAPageAndAStaleExtensionSocket_ReportsExtensionLinkedFalse()
    {
        using var rig = new SocketRig(pinned: "moz-extension://abc-123");
        rig.Open(origin: rig.Rig.LocalOrigin, localPage: true);
        rig.Open(origin: "moz-extension://old");
        rig.Open(SocketKind.Cli, null);

        Assert.False(Start(rig).GetProperty("extensionLinked").GetBoolean());
    }

    [Fact]
    public void Start_WithAnExtensionPeerLinked_ReportsExtensionLinkedTrueAndPushesSessionAdoptToIt()
    {
        using var rig = new SocketRig();
        var page = rig.Open(origin: rig.Rig.LocalOrigin, localPage: true);
        var extension = rig.Open();

        var answer = Start(rig);

        Assert.True(answer.GetProperty("extensionLinked").GetBoolean());
        var adopt = Assert.Single(rig.Sent(extension));
        Assert.Equal("session-adopt", adopt.GetProperty("type").GetString());
        Assert.Equal(answer.GetProperty("sessionId").GetString(), adopt.GetProperty("bootstrap").GetProperty("sessionId").GetString());
        Assert.Equal(answer.GetProperty("token").GetString(), adopt.GetProperty("bootstrap").GetProperty("token").GetString());
        Assert.Empty(rig.Sent(page));
    }

    [Fact]
    public void Start_AfterThePinIsCleared_ReportsExtensionLinkedFalseAndPushesNoSessionAdopt()
    {
        using var rig = new SocketRig();
        var extension = rig.Open();
        rig.Rig.PinnedOrigin = null;

        var answer = Start(rig);

        Assert.False(answer.GetProperty("extensionLinked").GetBoolean());
        Assert.Empty(rig.Sent(extension));
    }

    [Fact]
    public void Start_AnswerKeepsTheDocumentedKeysWhetherOrNotAnExtensionIsLinked()
    {
        using var rig = new SocketRig();

        var answer = Start(rig);

        Assert.Equal(
            ["port", "sessionId", "token", "agentIdentity", "friendlyName", "extensionLinked"],
            answer.EnumerateObject().Select(property => property.Name)
        );
    }

    private static long BeginWaitingStart(SocketRig rig) =>
        rig.Rig.BeginRequest("POST", "/start", $$"""{"cwd":"{{SessionRig.Cwd}}","waitForExtension":true}""", SessionRig.JsonHeaders, owner: true);

    [Fact]
    public void Start_WaitingForTheExtension_AnswersLinkedOnlyOnceTheExtensionConnectsToTheSession()
    {
        using var rig = new SocketRig();
        var extension = rig.Open();

        var request = BeginWaitingStart(rig);

        Assert.Null(rig.Rig.AnswerTo(request));
        var session = Assert.Single(rig.State.Sessions.Active());
        rig.Connect(extension, session);
        var answer = SessionRig.Parse(rig.Rig.AnswerTo(request)!);
        Assert.True(answer.GetProperty("extensionLinked").GetBoolean());
        Assert.Equal(session.SessionId, answer.GetProperty("sessionId").GetString());
    }

    [Fact]
    public void Start_WaitingForTheExtension_AnswersNotLinkedWhenTheWaitRunsOut()
    {
        using var rig = new SocketRig();
        rig.Open();

        var request = BeginWaitingStart(rig);

        Assert.Null(rig.Rig.AnswerTo(request));
        var timer = Assert.Single(rig.Rig.EffectsOf<Dg.Daemon.Runtime.StartTimer>(), start => start.Key == SocketLimits.StartLinkKey(request));
        Assert.Equal(TimeSpan.FromMilliseconds(5_000), timer.Due);
        rig.Rig.Send(new Dg.Daemon.Runtime.TimerFired(timer.Key));
        Assert.False(SessionRig.Parse(rig.Rig.AnswerTo(request)!).GetProperty("extensionLinked").GetBoolean());
    }

    [Fact]
    public void Start_WaitingForTheExtension_RefusesWhenTheSessionClosesDuringTheWait()
    {
        using var rig = new SocketRig();
        rig.Open();
        var request = BeginWaitingStart(rig);
        var session = Assert.Single(rig.State.Sessions.Active());

        rig.Rig.Send(new Dg.Daemon.Sessions.CloseSession(session.SessionId, Dg.Daemon.Sessions.CloseReason.Cli));
        var timer = Assert.Single(rig.Rig.EffectsOf<Dg.Daemon.Runtime.StartTimer>(), start => start.Key == SocketLimits.StartLinkKey(request));
        rig.Rig.Send(new Dg.Daemon.Runtime.TimerFired(timer.Key));

        Assert.Equal(409, rig.Rig.AnswerTo(request)!.Status);
    }

    [Fact]
    public void Start_WaitingForTheExtensionWithNoExtensionSocket_AnswersNotLinkedAtOnce()
    {
        using var rig = new SocketRig();

        var request = BeginWaitingStart(rig);

        Assert.False(SessionRig.Parse(rig.Rig.AnswerTo(request)!).GetProperty("extensionLinked").GetBoolean());
    }

    [Fact]
    public void Start_WaitingForTheExtension_IgnoresAPageThatConnectsToTheSession()
    {
        using var rig = new SocketRig();
        rig.Open();
        var request = BeginWaitingStart(rig);
        var session = Assert.Single(rig.State.Sessions.Active());

        rig.OpenPage(session);

        Assert.Null(rig.Rig.AnswerTo(request));
    }
}

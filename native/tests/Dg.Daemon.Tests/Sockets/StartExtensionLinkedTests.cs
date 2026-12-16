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
}

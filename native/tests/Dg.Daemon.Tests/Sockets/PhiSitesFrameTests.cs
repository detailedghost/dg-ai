using System.Text.Json;
using Dg.Daemon.State;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Sockets;

public sealed class PhiSitesFrameTests
{
    private const string Phi = "https://chart.phi.test";
    private const string Other = "http://records.phi.test:8080";

    private static List<JsonElement> PhiFrames(SocketRig rig, long socket) =>
        [.. rig.Sent(socket).Where(frame => frame.GetProperty("type").GetString() == "phi-sites")];

    private static string[] SitesOf(JsonElement frame) => [.. frame.GetProperty("sites").EnumerateArray().Select(site => site.GetString()!)];

    [Fact]
    public void Connect_OfTheExtension_SendsTheConfiguredListRightAfterTheSessionList()
    {
        using var rig = new SocketRig();
        rig.Rig.PwPhi = new PhiSitesRead([Phi, Other], false);
        var session = rig.Rig.StartSession();

        var extension = rig.OpenExtension(session);

        Assert.Equal(["session-list", "phi-sites"], rig.SentTypes(extension));
        var frame = PhiFrames(rig, extension).Single();
        Assert.Equal([Phi, Other], SitesOf(frame));
        Assert.True(frame.GetProperty("readable").GetBoolean());
        Assert.Equal(session.SessionId, frame.GetProperty("sessionId").GetString());
        Assert.Equal(1, frame.GetProperty("protocolVersion").GetInt32());
        Assert.DoesNotContain(session.Token.Reveal(), frame.GetRawText());
    }

    [Fact]
    public void Connect_OfTheExtensionOnAFreshHome_StillGetsTheListBeforeTheOriginIsPinned()
    {
        using var rig = new SocketRig(pinned: null);
        rig.Rig.PwPhi = new PhiSitesRead([Phi], false);
        var session = rig.Rig.StartSession();

        var extension = rig.OpenExtension(session);

        Assert.Equal([Phi], SitesOf(PhiFrames(rig, extension).Single()));
    }

    [Fact]
    public void Connect_WithNothingListed_SendsAReadableEmptyList()
    {
        using var rig = new SocketRig();
        rig.Rig.PwPhi = new PhiSitesRead([], false);

        var extension = rig.OpenExtension(rig.Rig.StartSession());

        var frame = PhiFrames(rig, extension).Single();
        Assert.Empty(SitesOf(frame));
        Assert.True(frame.GetProperty("readable").GetBoolean());
    }

    [Fact]
    public void Connect_WhenTheConfigCannotBeRead_SaysUnreadableWithNoSites()
    {
        using var rig = new SocketRig();
        rig.Rig.PwPhi = new PhiSitesRead([Phi], true);

        var extension = rig.OpenExtension(rig.Rig.StartSession());

        var frame = PhiFrames(rig, extension).Single();
        Assert.Empty(SitesOf(frame));
        Assert.False(frame.GetProperty("readable").GetBoolean());
    }

    [Fact]
    public void Connect_OfALocalPage_GetsNoList()
    {
        using var rig = new SocketRig();
        rig.Rig.PwPhi = new PhiSitesRead([Phi], false);

        var page = rig.OpenPage(rig.Rig.StartSession());

        Assert.Empty(PhiFrames(rig, page));
    }

    [Fact]
    public void Connect_OfAPeerWithAnotherOrigin_GetsNoList()
    {
        using var rig = new SocketRig();
        rig.Rig.PwPhi = new PhiSitesRead([Phi], false);

        var peer = rig.OpenExtension(rig.Rig.StartSession(), origin: "https://evil.example");

        Assert.Empty(PhiFrames(rig, peer));
    }

    [Fact]
    public void Keepalive_AfterTheListChanges_SendsTheNewListOnceAndThenNothing()
    {
        using var rig = new SocketRig();
        rig.Rig.PwPhi = new PhiSitesRead([Phi], false);
        var session = rig.Rig.StartSession();
        var extension = rig.OpenExtension(session);

        rig.Frame(extension, SocketRig.Chat("keepalive", session));
        Assert.Single(PhiFrames(rig, extension));

        rig.Rig.PwPhi = new PhiSitesRead([Phi, Other], false);
        rig.Frame(extension, SocketRig.Chat("keepalive", session));
        rig.Rig.PwPhi = new PhiSitesRead([Phi, Other], false);
        rig.Frame(extension, SocketRig.Chat("keepalive", session));

        Assert.Equal([[Phi], [Phi, Other]], PhiFrames(rig, extension).Select(SitesOf));
    }

    [Fact]
    public void Keepalive_AfterTheConfigBreaksAndIsFixed_SendsUnreadableAndThenTheListAgain()
    {
        using var rig = new SocketRig();
        rig.Rig.PwPhi = new PhiSitesRead([Phi], false);
        var session = rig.Rig.StartSession();
        var extension = rig.OpenExtension(session);

        rig.Rig.PwPhi = new PhiSitesRead([], true);
        rig.Frame(extension, SocketRig.Chat("keepalive", session));
        rig.Rig.PwPhi = new PhiSitesRead([Phi], false);
        rig.Frame(extension, SocketRig.Chat("keepalive", session));

        Assert.Equal([true, false, true], PhiFrames(rig, extension).Select(frame => frame.GetProperty("readable").GetBoolean()));
    }

    [Fact]
    public void Keepalive_FromASocketThatIsNotTheExtension_GetsNoList()
    {
        using var rig = new SocketRig();
        rig.Rig.PwPhi = new PhiSitesRead([Phi], false);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);

        rig.Frame(page, SocketRig.Chat("keepalive", session));

        Assert.Empty(PhiFrames(rig, page));
    }

    [Fact]
    public void Connect_Again_SendsTheListAgain()
    {
        using var rig = new SocketRig();
        rig.Rig.PwPhi = new PhiSitesRead([Phi], false);
        var session = rig.Rig.StartSession();
        var extension = rig.OpenExtension(session);

        rig.Connect(extension, session);

        Assert.Equal(2, PhiFrames(rig, extension).Count);
    }
}

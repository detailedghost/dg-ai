namespace Dg.Daemon.Tests.Sockets;

public sealed class WsUpgradeTests
{
    private const string RefusedExtension = "refused: requires the DeeGee extension Origin";
    private const string Mismatch =
        "refused: Origin does not match the pinned extension origin — if the extension moved (e.g. an unpacked reload from a new path), run `dg daemon origin clear` and reconnect";

    private static readonly IReadOnlyDictionary<string, string> UpgradeHeaders = new Dictionary<string, string>
    {
        ["Upgrade"] = "websocket",
        ["Connection"] = "Upgrade",
        ["Sec-WebSocket-Version"] = "13",
        ["Sec-WebSocket-Key"] = "dGhlIHNhbXBsZSBub25jZQ==",
    };

    private static IReadOnlyDictionary<string, string> With(string? origin, string? bearer = null)
    {
        var headers = new Dictionary<string, string>(UpgradeHeaders);
        if (origin is not null)
            headers["Origin"] = origin;
        if (bearer is not null)
            headers["Authorization"] = $"Bearer {bearer}";
        return headers;
    }

    private static DaemonResponse Upgrade(SessionRig rig, string? origin, string? bearer = null, string query = "") =>
        rig.Request("GET", query.Length == 0 ? "/ws" : $"/ws?{query}", headers: With(origin, bearer));

    private static IEnumerable<PinOriginForUpgrade> Pins(SessionRig rig) => rig.EffectsOf<PinOriginForUpgrade>();

    [Fact]
    public void Upgrade_UnpinnedMozExtensionOrigin_UpgradesAndPinsIt()
    {
        var rig = new SessionRig { PinnedOrigin = null };

        var answer = Upgrade(rig, "moz-extension://abc-123");

        Assert.True(answer.UpgradeToWebSocket);
        Assert.Equal("moz-extension://abc-123", Assert.Single(Pins(rig)).Origin);
    }

    [Fact]
    public void Upgrade_UnpinnedChromeOriginEqualToTheConstant_UpgradesAndPinsIt()
    {
        var rig = new SessionRig { PinnedOrigin = null };

        var answer = Upgrade(rig, Origin.ChromeExtensionOrigin);

        Assert.True(answer.UpgradeToWebSocket);
        Assert.Equal(Origin.ChromeExtensionOrigin, Assert.Single(Pins(rig)).Origin);
    }

    [Fact]
    public void Upgrade_ChromeOriginThatIsNotTheConstant_Gets400WithNoSniffAndNoPin()
    {
        var rig = new SessionRig { PinnedOrigin = null };

        var answer = Upgrade(rig, "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");

        Assert.Equal(400, answer.Status);
        Assert.Equal(RefusedExtension, SessionRig.Text(answer));
        Assert.True(answer.NoSniff);
        Assert.Empty(Pins(rig));
    }

    [Theory]
    [InlineData("https://evil.example")]
    [InlineData("null")]
    public void Upgrade_NonExtensionOrigin_Gets400WithTheExtensionOriginText(string origin)
    {
        var rig = new SessionRig { PinnedOrigin = null };

        var answer = Upgrade(rig, origin);

        Assert.Equal(400, answer.Status);
        Assert.Equal(RefusedExtension, SessionRig.Text(answer));
        Assert.True(answer.NoSniff);
    }

    [Fact]
    public void Upgrade_OriginThatDiffersFromThePin_Gets400WithTheBunTextAndNoSniff()
    {
        var rig = new SessionRig { PinnedOrigin = "moz-extension://pinned" };

        var answer = Upgrade(rig, "moz-extension://other");

        Assert.Equal(400, answer.Status);
        Assert.Equal(Mismatch, SessionRig.Text(answer));
        Assert.True(answer.NoSniff);
        Assert.Empty(Pins(rig));
    }

    [Fact]
    public void Upgrade_OriginEqualToThePin_Upgrades()
    {
        var rig = new SessionRig { PinnedOrigin = "moz-extension://pinned" };

        var answer = Upgrade(rig, "moz-extension://pinned");

        Assert.True(answer.UpgradeToWebSocket);
    }

    [Fact]
    public void Upgrade_ForeignHost_IsRefusedBeforeTheOriginCheckAndPinsNothing()
    {
        var rig = new SessionRig { PinnedOrigin = null };

        var answer = rig.Request("GET", "/ws", headers: With("moz-extension://abc-123"), host: "evil.example:4100");

        Assert.Equal(400, answer.Status);
        Assert.Equal("refused: Host header is not the loopback authority", SessionRig.Text(answer));
        Assert.False(answer.NoSniff);
        Assert.Empty(Pins(rig));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Upgrade_LocalPageWithALiveToken_UpgradesFromQueryOrBearerAndNeverPins(bool bearer)
    {
        var rig = new SessionRig { PinnedOrigin = null };
        var session = rig.StartSession();
        var token = session.Token.Reveal();

        var answer = bearer ? Upgrade(rig, rig.LocalOrigin, bearer: token) : Upgrade(rig, rig.LocalOrigin, query: $"token={Uri.EscapeDataString(token)}");

        Assert.True(answer.UpgradeToWebSocket);
        Assert.Empty(Pins(rig));
    }

    [Fact]
    public void Upgrade_LocalPageWithADeadOrMissingToken_Gets403RefusedWithNoSniff()
    {
        var rig = new SessionRig { PinnedOrigin = null };

        foreach (var answer in new[] { Upgrade(rig, rig.LocalOrigin, bearer: "dead-token"), Upgrade(rig, rig.LocalOrigin) })
        {
            Assert.Equal(403, answer.Status);
            Assert.Equal("refused", SessionRig.Text(answer));
            Assert.True(answer.NoSniff);
        }
    }

    [Fact]
    public void Upgrade_NoOriginAndAToken_IsNotALocalPageAndGets400()
    {
        var rig = new SessionRig { PinnedOrigin = null };
        var session = rig.StartSession();

        var answer = Upgrade(rig, null, bearer: session.Token.Reveal());

        Assert.Equal(400, answer.Status);
        Assert.Equal(RefusedExtension, SessionRig.Text(answer));
    }

    [Fact]
    public void Upgrade_GoodOriginWithoutUpgradeHeaders_AnswersUpgradeFailedAfterThePin()
    {
        var rig = new SessionRig { PinnedOrigin = null };

        var answer = rig.Request("GET", "/ws", headers: new Dictionary<string, string> { ["Origin"] = "moz-extension://abc-123" });

        Assert.Equal(500, answer.Status);
        Assert.Equal("upgrade failed", SessionRig.Text(answer));
        Assert.False(answer.UpgradeToWebSocket);
        Assert.Equal("moz-extension://abc-123", Assert.Single(Pins(rig)).Origin);
    }

    [Fact]
    public void Upgrade_WhenThePinWriteFails_Answers500InternalErrorWithNoSniffAndDoesNotUpgrade()
    {
        var rig = new SessionRig { PinnedOrigin = null, Fail = effect => effect is PinOriginForUpgrade };

        var answer = Upgrade(rig, "moz-extension://abc-123");

        Assert.Equal(500, answer.Status);
        Assert.Equal(DaemonResponse.InternalError.Status, answer.Status);
        Assert.Equal(SessionRig.Text(DaemonResponse.InternalError), SessionRig.Text(answer));
        Assert.True(answer.NoSniff);
        Assert.False(answer.UpgradeToWebSocket);
    }

    [Fact]
    public void Upgrade_WhenThePinWriteSucceeds_UpgradesAfterTheWrite()
    {
        var rig = new SessionRig { PinnedOrigin = null };

        var answer = Upgrade(rig, "moz-extension://abc-123");

        Assert.True(answer.UpgradeToWebSocket);
        Assert.Contains(rig.Messages, message => message is UpgradePinned { CanUpgrade: true });
    }

    [Fact]
    public void Upgrade_ReadsNoBodyAndTouchesNoSessionState()
    {
        var rig = new SessionRig { PinnedOrigin = null };

        Upgrade(rig, "moz-extension://abc-123");

        Assert.Empty(rig.EffectsOf<ReadBody>());
        Assert.Empty(rig.State.Sessions.Records);
    }
}

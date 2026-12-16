using Dg.Daemon.Http;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Sockets;

public sealed class CliUpgradeTests
{
    [Theory]
    [InlineData("http://evil.example")]
    [InlineData("https://localhost:3000")]
    public void Upgrade_BrowserOrigin_Gets400WithTheBunText(string origin)
    {
        using var rig = new CliRig();
        var session = rig.Start();

        var opened = rig.TryOpen(session.SessionId, session.Token.Reveal(), origin);

        Assert.Equal(400, opened.Answer.Status);
        Assert.Equal(CliRig.RefusedBrowser, SessionRig.Text(opened.Answer));
        Assert.False(opened.Answer.UpgradeToWebSocket);
        Assert.Null(opened.SocketId);
    }

    [Fact]
    public void Upgrade_BrowserOriginWithABadToken_StillGets400BeforeTheCapabilityCheck()
    {
        using var rig = new CliRig();
        var session = rig.Start();

        var opened = rig.TryOpen(session.SessionId, "wrong", "http://evil.example");

        Assert.Equal(400, opened.Answer.Status);
    }

    [Theory]
    [InlineData("moz-extension://abc-123")]
    [InlineData("not a url")]
    public void Upgrade_OriginThatIsNotHttp_IsNotRefusedAsABrowserOrigin(string origin)
    {
        using var rig = new CliRig();
        var session = rig.Start();

        var opened = rig.TryOpen(session.SessionId, session.Token.Reveal(), origin);

        Assert.True(opened.Answer.UpgradeToWebSocket);
    }

    [Theory]
    [InlineData("wrong-token-of-another-length-than-the-real-one-by-far-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx")]
    [InlineData("x")]
    [InlineData("")]
    public void Upgrade_WrongToken_Gets401WithTheBunTextAndNoSniff(string token)
    {
        using var rig = new CliRig();
        var session = rig.Start();

        var opened = rig.TryOpen(session.SessionId, token);

        Assert.Equal(401, opened.Answer.Status);
        Assert.Equal(CliRig.RefusedCapability, SessionRig.Text(opened.Answer));
        Assert.True(opened.Answer.NoSniff);
        Assert.Null(opened.SocketId);
    }

    [Fact]
    public void Upgrade_SameLengthWrongToken_Gets401()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var token = session.Token.Reveal();
        var flipped = string.Concat(token[..^1], token[^1] == 'a' ? 'b' : 'a');

        var opened = rig.TryOpen(session.SessionId, flipped);

        Assert.Equal(401, opened.Answer.Status);
    }

    [Fact]
    public void Upgrade_UnknownSessionId_Gets401()
    {
        using var rig = new CliRig();
        var session = rig.Start();

        var opened = rig.TryOpen("no-such-session", session.Token.Reveal());

        Assert.Equal(401, opened.Answer.Status);
        Assert.Equal(CliRig.RefusedCapability, SessionRig.Text(opened.Answer));
    }

    [Fact]
    public void Upgrade_MissingSessionIdOrToken_Gets401()
    {
        using var rig = new CliRig();
        var session = rig.Start();

        Assert.Equal(401, rig.TryOpen(null, session.Token.Reveal()).Answer.Status);
        Assert.Equal(401, rig.TryOpen(session.SessionId, null).Answer.Status);
    }

    [Fact]
    public void Upgrade_ClosedSession_Gets401()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        rig.Rig.Send(new CloseSession(session.SessionId, CloseReason.Cli));

        var opened = rig.TryOpen(session.SessionId, session.Token.Reveal());

        Assert.Equal(401, opened.Answer.Status);
    }

    [Fact]
    public void Upgrade_GrantHeadersWithNoSessionId_Get401WithTheCapabilityRefusal()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var grant = new Dictionary<string, string>
        {
            [CliWire.GrantPrefixHeader] = "prefix",
            [CliWire.GrantTokenHeader] = "grant-token",
        };

        var opened = rig.TryOpen(null, null, extra: grant);

        Assert.Equal(401, opened.Answer.Status);
        Assert.Equal(CliRig.RefusedCapability, SessionRig.Text(opened.Answer));
        Assert.True(opened.Answer.NoSniff);
    }

    [Fact]
    public void Upgrade_GrantHeadersBesideValidSessionCredentials_UpgradesWithTheSessionCredentialsAndMarksTheSessionCliAttached()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var grant = new Dictionary<string, string>
        {
            [CliWire.GrantPrefixHeader] = "prefix",
            [CliWire.GrantTokenHeader] = "grant-token",
        };

        var opened = rig.TryOpen(session.SessionId, session.Token.Reveal(), extra: grant);

        Assert.True(opened.Answer.UpgradeToWebSocket);
        Assert.Equal(101, opened.Answer.Status);
        Assert.True(rig.Rig.State.Sessions.Get(session.SessionId)!.CliAttached);
        Assert.Equal(session.SessionId, rig.Rig.State.Sockets.Get(opened.SocketId!.Value)!.Capabilities.Single().SessionId);
    }

    [Fact]
    public void Upgrade_GoodCredentials_UpgradesAndMarksTheSessionCliAttachedWithOneSessionsChanged()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        rig.Rig.Clear();
        var before = rig.Rig.Messages.OfType<SessionsChanged>().Count(changed => changed.SessionId == session.SessionId);

        var opened = rig.TryOpen(session.SessionId, session.Token.Reveal());

        Assert.True(opened.Answer.UpgradeToWebSocket);
        Assert.Equal(101, opened.Answer.Status);
        var record = rig.Rig.State.Sessions.Get(session.SessionId)!;
        Assert.True(record.CliAttached);
        Assert.Equal(before + 1, rig.Rig.Messages.OfType<SessionsChanged>().Count(changed => changed.SessionId == session.SessionId));
        Assert.Single(rig.Rig.EffectsOf<SaveSession>(), save => save.Session.CliAttached);
    }

    [Fact]
    public void Upgrade_SecondSocketOfAnAttachedSession_RaisesNoSecondSessionsChanged()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        rig.Open(session);
        var before = rig.Rig.Messages.OfType<SessionsChanged>().Count();

        rig.Open(session);

        Assert.Equal(before, rig.Rig.Messages.OfType<SessionsChanged>().Count());
    }

    [Fact]
    public void ToString_UpgradeRequestAndSocketRecords_NeverPrintTheSessionToken()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var token = session.Token.Reveal();
        var head = new DaemonRequest("GET", ChatFormat.CliPath, new Dictionary<string, string>(), ReadOnlyMemory<byte>.Empty) { SessionToken = new(token) };
        var socket = rig.Open(session);

        var printed = new object[]
        {
            head,
            new HttpRequestReceived(1, head),
            new SocketOpened(1, SocketKind.Cli, null, false) { Capability = new Capability(session.SessionId, new(token)) },
            rig.Rig.State.Sockets.Get(socket)!,
            rig.Rig.State.Sockets,
            rig.Rig.State.Sessions.Get(session.SessionId)!,
        };

        foreach (var item in printed)
            Assert.DoesNotContain(token, item.ToString(), StringComparison.Ordinal);
        Assert.Equal(session.SessionId, rig.Rig.State.Sockets.Get(socket)!.Capabilities.Single().SessionId);
    }

    [Fact]
    public void Upgrade_AttachSaveFails_Gets500NoSniffWithNoUpgradeAndNoSessionsChanged()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        rig.Rig.Clear();
        rig.Rig.Fail = effect => effect is SaveSession;
        var before = rig.Rig.Messages.OfType<SessionsChanged>().Count();

        var opened = rig.TryOpen(session.SessionId, session.Token.Reveal());

        Assert.False(opened.Answer.UpgradeToWebSocket);
        Assert.Equal(500, opened.Answer.Status);
        Assert.True(opened.Answer.NoSniff);
        Assert.Equal(before, rig.Rig.Messages.OfType<SessionsChanged>().Count());
        Assert.Empty(rig.Rig.State.Http.CliUpgrades);
        Assert.Null(opened.SocketId);
        Assert.Equal(0, rig.Rig.State.Sockets.OpenCount);
        Assert.DoesNotContain(rig.Rig.EffectsOf<Respond>(), respond => respond.Response.UpgradeToWebSocket);
    }

    [Fact]
    public void ToString_PendingCliUpgradeState_HoldsNoTokenAndNamesTheSession()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var token = session.Token.Reveal();
        var state = HttpState.Empty.WithCliUpgrade(new PendingCliUpgrade(7, session.SessionId, true));

        var printed = new object[] { state.CliUpgrades[7], state, state.CliUpgrades };

        foreach (var item in printed)
            Assert.DoesNotContain(token, item.ToString(), StringComparison.Ordinal);
        Assert.Contains(session.SessionId, state.CliUpgrades[7].ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void Upgrade_GoodCredentials_RaisesSessionsChangedAfterTheSaveAndBeforeTheUpgradeAnswer()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        rig.Rig.Clear();

        rig.TryOpen(session.SessionId, session.Token.Reveal());

        var effects = rig.Rig.Effects.ToList();
        var save = effects.FindIndex(effect => effect is SaveSession { Session.CliAttached: true });
        var changed = effects.FindIndex(effect => effect is Raise { Message: SessionsChanged });
        var answer = effects.FindIndex(effect => effect is Respond { Response.UpgradeToWebSocket: true });
        Assert.True(save >= 0 && changed > save && answer > changed);
        Assert.Empty(rig.Rig.State.Http.CliUpgrades);
    }

    [Fact]
    public void Upgrade_SessionAlreadyAttached_AnswersAtOnceWithNoSave()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        rig.Open(session);
        rig.Rig.Clear();
        var before = rig.Rig.Messages.OfType<SessionsChanged>().Count();

        var opened = rig.TryOpen(session.SessionId, session.Token.Reveal());

        Assert.Equal(101, opened.Answer.Status);
        Assert.Empty(rig.Rig.EffectsOf<SaveSession>());
        Assert.Equal(before, rig.Rig.Messages.OfType<SessionsChanged>().Count());
    }
}

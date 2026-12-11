using Dg.Core.Redact;
using Dg.Daemon.Sessions;

namespace Dg.Daemon.Tests.Sessions;

[Collection(SharedSecretRegistryCollection.Name)]
public sealed class SessionSecrecyTests
{
    private static (SessionRig Rig, List<string> Secrets) Scenario()
    {
        var rig = new SessionRig { PinnedOrigin = Origin.ChromeExtensionOrigin };
        var secrets = new List<string> { SessionRig.OwnerValue };
        var caller = rig.StartSession();
        var target = rig.StartSession();
        secrets.Add(caller.Token.Reveal());
        secrets.Add(target.Token.Reveal());
        rig.Send(new CliAttached(target.SessionId));
        var local = new Dictionary<string, string> { ["Origin"] = $"http://127.0.0.1:{rig.Port}", ["Authorization"] = $"Bearer {caller.Token.Reveal()}" };
        rig.Request("POST", "/attach", $$"""{"sessionId":"{{target.SessionId}}"}""", local);
        secrets.Add(SessionRig.Parse(rig.Post("/chat/code", $$"""{"sessionId":"{{caller.SessionId}}"}""")).GetProperty("code").GetString()!);
        rig.Get($"/sessions/local?session={target.SessionId}");
        rig.Send(new CloseSession(caller.SessionId, CloseReason.Cli));
        rig.Send(new CloseAllSessions(CloseReason.DaemonShutdown));
        return (rig, secrets);
    }

    [Fact]
    public void ToString_OfEveryStateMessageEffectAndFactOfAFullScenario_HoldsNoTokenOwnerTokenOrCode()
    {
        var (rig, secrets) = Scenario();
        List<string> printed =
        [
            rig.State.ToString()!,
            rig.State.Sessions.ToString()!,
            .. rig.State.Sessions.Records.Select(record => record.ToString()!),
            .. rig.Messages.Select(message => message.ToString()!),
            .. rig.Effects.Select(effect => effect.ToString()!),
            .. rig.Facts.Select(facts => facts.ToString()),
            .. rig.Facts.Where(facts => facts.Random is not null).Select(facts => facts.Random!.ToString()!),
        ];

        foreach (var secret in secrets)
            Assert.DoesNotContain(printed, line => line.Contains(secret, StringComparison.Ordinal));
        foreach (var block in rig.Facts.Where(facts => facts.Random is not null).Select(facts => facts.Random!).Take(3))
            Assert.DoesNotContain(SessionRig.TokenOf(block), string.Join('\n', printed), StringComparison.Ordinal);
    }

    [Fact]
    public void ToString_OfASessionRecord_ShowsTheRedactedHolderAndNotTheToken()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();

        var printed = record.ToString();

        Assert.DoesNotContain(record.Token.Reveal(), printed, StringComparison.Ordinal);
        Assert.Contains("[redacted]", printed, StringComparison.Ordinal);
        Assert.Contains(record.SessionId, printed, StringComparison.Ordinal);
    }

    [Fact]
    public void SessionSummary_HasNoMemberThatCouldHoldAToken()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();

        var summary = rig.State.Sessions.List().Single();

        Assert.DoesNotContain(record.Token.Reveal(), summary.ToString(), StringComparison.Ordinal);
    }
}

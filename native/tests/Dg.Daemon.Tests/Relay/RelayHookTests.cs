using Dg.Daemon.Relay;

namespace Dg.Daemon.Tests.Relay;

public sealed class RelayHookTests
{
    private const string Result = "cli-pw-ext-result";

    private static RelayRig RigWith(RelayHookSeam hooks) => new(configure: state => state with { Relay = state.Relay with { Hooks = hooks } });

    private static IReadOnlyList<string> Logs(RelayRig rig) => [.. rig.Rig.Effects.OfType<WriteLog>().Select(line => line.Text).Where(text => text.StartsWith("relay ", StringComparison.Ordinal))];

    [Fact]
    public void PrepareHook_ThatThrows_RefusesTheRequestWithTheFallbackTextAndLogsTheErrorClassOnly()
    {
        using var rig = RigWith(new RelayHookSeam { Prepare = _ => throw new InvalidOperationException("secret detail") });
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.Post(cli, RelayRig.PwRequest("r-1"));

        var answer = Assert.Single(rig.Sent(cli, Result));
        Assert.False(answer.GetProperty("ok").GetBoolean());
        Assert.Equal(RelayReducer.PrepareFallback, answer.GetProperty("error").GetString());
        Assert.Empty(rig.Sent(extension, "pw-ext-browser-request"));
        Assert.Equal(["relay pw-ext prepare hook threw InvalidOperationException"], Logs(rig));
    }

    [Fact]
    public void TimeoutText_ThatThrows_AnswersTheFallbackTextAfterTheExtensionCancel()
    {
        using var rig = RigWith(new RelayHookSeam { TimeoutText = _ => throw new FormatException("secret detail") });
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1", timeoutMs: 20));
        var mark = rig.WireMark;

        rig.Advance(TimeSpan.FromMilliseconds(20));

        Assert.Equal([(extension, "pw-ext-browser-cancel"), (cli, Result)], rig.RelayWire(mark).Select(frame => (frame.SocketId, frame.Type)).ToList());
        Assert.Equal(RelayReducer.TimeoutFallback, Assert.Single(rig.Sent(cli, Result)).GetProperty("error").GetString());
        Assert.Equal(["relay pw-ext timeout hook threw FormatException"], Logs(rig));
    }

    [Fact]
    public void SettledHook_ThatThrows_StillDeliversTheCliResult()
    {
        using var rig = RigWith(new RelayHookSeam { Settled = (_, _) => throw new InvalidOperationException("secret detail") });
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        rig.Post(extension, rig.PwResult("r-1"));

        Assert.True(Assert.Single(rig.Sent(cli, Result)).GetProperty("ok").GetBoolean());
        Assert.Equal(["relay pw-ext settled hook threw InvalidOperationException"], Logs(rig));
        Assert.DoesNotContain(Logs(rig), line => line.Contains("secret", StringComparison.Ordinal));
    }

    [Fact]
    public void SettledHook_ThatThrows_StillSettlesBothPendingRequestsWhenTheSessionCloses()
    {
        using var rig = RigWith(new RelayHookSeam { Settled = (_, _) => throw new InvalidOperationException("secret detail") });
        var cli = rig.OpenCli();
        rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("p-1"));
        rig.Post(cli, RelayRig.PwRequest("p-2"));

        rig.CloseSession();

        var answers = rig.Sent(cli, Result);
        Assert.Equal(["p-1", "p-2"], answers.Select(frame => frame.GetProperty("requestId").GetString()).ToList());
        Assert.All(answers, frame => Assert.Equal(RelayTexts.PwExtClosed, frame.GetProperty("error").GetString()));
        Assert.Empty(rig.State.Relay.Of(RelayFeatureId.PwExt).Pending);
        Assert.Equal(2, Logs(rig).Count(line => line == "relay pw-ext settled hook threw InvalidOperationException"));
    }
}

using System.Text.Json.Nodes;
using Dg.Daemon.Sockets;
using Dg.Core.Credentials;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Sockets;

public sealed class CliRecvTests
{
    private const int DefaultTimeoutMs = 30_000;
    private const int BackstopMs = 5_000;

    private static IReadOnlyList<TimeSpan> Dues(CliRig rig) => [.. rig.Timers.Values.Select(due => due - rig.Rig.Now).Order()];

    [Fact]
    public void Recv_NonBlockingWithNothingToClaim_AnswersEmptyAtOnceAndArmsNoTimer()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());

        rig.Recv(cli, block: false);

        var frame = Assert.Single(rig.Results(cli));
        Assert.Equal("empty", frame.GetProperty("outcome").GetString());
        Assert.False(frame.TryGetProperty("message", out _));
        Assert.Empty(rig.Timers);
    }

    [Fact]
    public void Recv_HumanMessageWaiting_DeliversItWithAClaimId()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.HumanSays(session, "hello agent", "m-1");

        rig.Recv(cli, block: false);

        var result = Assert.Single(rig.Results(cli));
        Assert.Equal("delivered", result.GetProperty("outcome").GetString());
        var message = result.GetProperty("message");
        Assert.Equal("hello agent", message.GetProperty("body").GetString());
        Assert.Equal("m-1", message.GetProperty("id").GetString());
        Assert.Equal("user", message.GetProperty("role").GetString());
        Assert.False(string.IsNullOrEmpty(message.GetProperty("claimId").GetString()));
    }

    [Fact]
    public void Recv_BlockingWithNothingToClaim_ArmsATimeoutOfThirtySecondsAndABackstopOfFive()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());

        rig.Recv(cli, block: true);

        Assert.Equal([TimeSpan.FromMilliseconds(BackstopMs), TimeSpan.FromMilliseconds(DefaultTimeoutMs)], Dues(rig));
        Assert.Empty(rig.Results(cli));
    }

    [Fact]
    public void Recv_TimeoutElapses_AnswersTimeoutOnceAndCancelsBothTimers()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());
        rig.Recv(cli, block: true, timeoutMs: 800);

        rig.Advance(TimeSpan.FromMilliseconds(800));

        Assert.Equal(["timeout"], rig.Outcomes(cli));
        Assert.Empty(rig.Timers);
        rig.Advance(TimeSpan.FromMinutes(10));
        Assert.Equal(["timeout"], rig.Outcomes(cli));
    }

    [Fact]
    public void Recv_TimeoutZero_TimesOutAtOnceWithADueOfZero()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());

        rig.Recv(cli, block: true, timeoutMs: 0);

        Assert.Contains(TimeSpan.Zero, Dues(rig));
        rig.Advance(TimeSpan.Zero);
        Assert.Equal(["timeout"], rig.Outcomes(cli));
    }

    [Fact]
    public void Recv_FractionalTimeoutMs_IsAcceptedAsInBun()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());

        rig.Sockets.Raw(cli, """{"type":"cli-recv","block":true,"timeoutMs":1.5}""");
        rig.Absorb();
        rig.Advance(TimeSpan.FromMilliseconds(2));

        Assert.Equal(["timeout"], rig.Outcomes(cli));
        Assert.DoesNotContain(rig.Sockets.SentTypes(cli), type => type == "error");
    }

    [Fact]
    public void Recv_TimeoutAtTheMaximum_IsAcceptedWithThatDue()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());

        rig.Recv(cli, block: true, timeoutMs: 300_000);

        Assert.Equal(TimeSpan.FromMilliseconds(300_000), Dues(rig).Max());
        Assert.DoesNotContain(rig.Sockets.SentTypes(cli), type => type == "error");
    }

    [Theory]
    [InlineData("""{"type":"cli-recv","block":true,"timeoutMs":300001}""")]
    [InlineData("""{"type":"cli-recv","block":true,"timeoutMs":-1}""")]
    [InlineData("""{"type":"cli-recv","block":true,"timeoutMs":"5"}""")]
    [InlineData("""{"type":"cli-recv","block":"yes"}""")]
    [InlineData("""{"type":"cli-recv"}""")]
    public void Recv_InvalidFrame_GetsAnErrorCountsOneInvalidFrameAndParksNothing(string frame)
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());

        rig.Sockets.Raw(cli, frame);
        rig.Absorb();

        Assert.Equal("error", rig.Sockets.SentTypes(cli).Last());
        Assert.Empty(rig.Results(cli));
        Assert.Empty(rig.Timers);
        Assert.Equal(1, rig.Rig.State.Sockets.Get(cli)!.InvalidFrames);
    }

    [Fact]
    public void Recv_MessageArrivesDuringTheWait_DeliversOnceWithoutWaitingForAnyTimer()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Recv(cli, block: true, timeoutMs: 20_000);
        var parked = rig.Rig.Now;

        rig.HumanSays(session, "wake up", "m-2");

        Assert.Equal(parked, rig.Rig.Now);
        Assert.Equal(["delivered"], rig.Outcomes(cli));
        Assert.Equal("wake up", rig.Results(cli)[0].GetProperty("message").GetProperty("body").GetString());
        Assert.Empty(rig.Timers);
        rig.HumanSays(session, "second", "m-3");
        rig.Advance(TimeSpan.FromSeconds(30));
        Assert.Equal(["delivered"], rig.Outcomes(cli));
    }

    [Fact]
    public void Recv_BackstopTick_ClaimsARowThatNoWakeAnnouncedAndOtherwiseArmsItselfAgain()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Recv(cli, block: true, timeoutMs: 20_000);

        rig.Advance(TimeSpan.FromMilliseconds(BackstopMs));

        Assert.Empty(rig.Outcomes(cli));
        Assert.Equal([TimeSpan.FromMilliseconds(BackstopMs), TimeSpan.FromMilliseconds(15_000)], Dues(rig));
        rig.Store.InsertMessage(session.SessionId, "quiet-1", "user", "no announcement", rig.Rig.Now);
        rig.Advance(TimeSpan.FromMilliseconds(BackstopMs));
        Assert.Equal(["delivered"], rig.Outcomes(cli));
        Assert.Empty(rig.Timers);
    }

    [Fact]
    public void Recv_CapabilityOfASessionThatIsNotActive_AnswersClosedAtOnce()
    {
        using var rig = new CliRig();
        var cli = rig.Sockets.OpenCli(new Capability("ghost-session", new("ghost-token")));

        rig.Recv(cli, block: true);

        Assert.Equal(["closed"], rig.Outcomes(cli));
        Assert.Empty(rig.Timers);
    }

    [Fact]
    public void Recv_AfterTheSessionClosed_GetsTheNeedsCliErrorBecauseTheCapabilityIsGone()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Rig.Send(new CloseSession(session.SessionId, CloseReason.Cli));
        rig.Absorb();

        rig.Recv(cli, block: false);

        var error = rig.Sockets.Sent(cli).Last();
        Assert.Equal("error", error.GetProperty("type").GetString());
        Assert.Equal("cli frame requires /cli", error.GetProperty("message").GetString());
        Assert.Equal(SocketLimits.TransportErrorSessionId, error.GetProperty("sessionId").GetString());
        Assert.Equal(1, rig.Rig.State.Sockets.Get(cli)!.InvalidFrames);
    }

    [Fact]
    public void Recv_SessionClosesDuringTheWait_AnswersClosedOnceAndCancelsTheTimers()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Recv(cli, block: true);

        rig.Rig.Send(new CloseSession(session.SessionId, CloseReason.Canvas));
        rig.Absorb();

        Assert.Equal(["closed"], rig.Outcomes(cli));
        Assert.Empty(rig.Timers);
    }

    [Fact]
    public void Recv_SocketClosesDuringTheWait_SendsNothingClaimsNothingAndDropsTheTimers()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Recv(cli, block: true);
        var before = rig.Rig.Effects.Count;

        rig.Close(cli);
        rig.HumanSays(session, "nobody is listening", "m-4");
        rig.Advance(TimeSpan.FromMinutes(1));

        Assert.Empty(rig.Results(cli));
        Assert.Empty(rig.Timers);
        var after = rig.Rig.Effects.Skip(before).Select(effect => effect.GetType().Name).ToList();
        Assert.DoesNotContain(after, name => name.StartsWith("Claim", StringComparison.Ordinal));
    }

    [Fact]
    public void SessionClosed_PagesGetSessionClosedBeforeTheParkedRecvGetsClosed()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        var page = rig.Sockets.OpenPage(session);
        rig.Recv(cli, block: true);
        var mark = rig.Rig.Effects.Count;

        rig.Rig.Send(new CloseSession(session.SessionId, CloseReason.Cli));
        rig.Absorb();

        var sends = rig.Rig.Effects.Skip(mark).OfType<SendFrame>().ToList();
        var pageAt = sends.FindIndex(send => send.SocketId == page && Type(send) == "session-closed");
        var cliAt = sends.FindIndex(send => send.SocketId == cli && Type(send) == "cli-recv-result");
        Assert.True(pageAt >= 0, "the page got no session-closed frame");
        Assert.True(cliAt > pageAt, "the closed result must follow the session-closed frame");
    }

    [Fact]
    public void Shutdown_ParkedRecv_GetsClosedThenItsSocketCloses()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());
        rig.Recv(cli, block: true);
        var mark = rig.Rig.Effects.Count;

        rig.Rig.Shutdown();

        Assert.Equal(["closed"], rig.Outcomes(cli));
        var effects = rig.Rig.Effects.Skip(mark).ToList();
        var sent = effects.FindIndex(effect => effect is SendFrame send && send.SocketId == cli && Type(send) == "cli-recv-result");
        var closed = effects.FindIndex(effect => effect is CloseSocket close && close.SocketId == cli);
        Assert.True(sent >= 0 && closed > sent);
    }

    [Fact]
    public void IdleInputs_ParkedRecv_CountsAsAnOpenSocketSoTheDaemonDoesNotIdleOut()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());
        rig.Recv(cli, block: true);

        var inputs = IdleInputs.Of(rig.Rig.State);

        Assert.True(inputs.Sockets >= 1);
        Assert.False(inputs.IsIdle);
    }

    [Fact]
    public void Recv_ClaimedMessageWithNoAck_IsDeliveredAgainOnlyAfterTheLease()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.HumanSays(session, "again please", "m-5");
        rig.Recv(cli, block: false);
        var first = rig.Results(cli)[0].GetProperty("message");

        rig.Advance(TimeSpan.FromMilliseconds(StoreLimits.DefaultClaimLeaseMs - 1_000));
        rig.Recv(cli, block: false);
        Assert.Equal(["delivered", "empty"], rig.Outcomes(cli));

        rig.Advance(TimeSpan.FromMilliseconds(2_000));
        rig.Recv(cli, block: false);
        var again = rig.Results(cli)[2];
        Assert.Equal("delivered", again.GetProperty("outcome").GetString());
        var message = again.GetProperty("message");
        Assert.Equal(first.GetProperty("id").GetString(), message.GetProperty("id").GetString());
        Assert.NotEqual(first.GetProperty("claimId").GetString(), message.GetProperty("claimId").GetString());
    }

    [Fact]
    public void Ack_ClaimedMessage_IsNeverDeliveredAgainEvenAfterTheLease()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.HumanSays(session, "once", "m-6");
        rig.Recv(cli, block: false);
        var claimId = rig.Results(cli)[0].GetProperty("message").GetProperty("claimId").GetString();

        rig.Send(cli, "cli-ack", new JsonObject { ["claimId"] = claimId });
        rig.Advance(TimeSpan.FromMilliseconds(StoreLimits.DefaultClaimLeaseMs * 2));
        rig.Recv(cli, block: false);

        Assert.Equal(["delivered", "empty"], rig.Outcomes(cli));
    }

    [Fact]
    public void Ack_UnknownClaimId_AnswersNothingAndChangesNothing()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());
        var before = rig.Sockets.Sent(cli).Count;

        rig.Send(cli, "cli-ack", new JsonObject { ["claimId"] = "no-such-claim" });

        Assert.Equal(before, rig.Sockets.Sent(cli).Count);
    }

    [Fact]
    public void Ack_EmptyClaimId_IsAnInvalidFrame()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());

        rig.Send(cli, "cli-ack", new JsonObject { ["claimId"] = "" });

        Assert.Equal("error", rig.Sockets.SentTypes(cli).Last());
        Assert.Equal(1, rig.Rig.State.Sockets.Get(cli)!.InvalidFrames);
    }

    [Fact]
    public void CliFrame_OnAWsSocket_GetsTheOnlyOnCliErrorAndOneInvalidFrame()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var ws = rig.Sockets.OpenExtension(session);

        rig.Sockets.Raw(ws, """{"type":"cli-recv","block":false}""");

        var error = rig.Sockets.Sent(ws).Last();
        Assert.Equal("error", error.GetProperty("type").GetString());
        Assert.Equal("cli-* frames are accepted only on /cli", error.GetProperty("message").GetString());
        Assert.Equal(SocketLimits.TransportErrorSessionId, error.GetProperty("sessionId").GetString());
        Assert.Equal(1, rig.Rig.State.Sockets.Get(ws)!.InvalidFrames);
    }

    [Fact]
    public void CliFrame_Touch_SavesTheSessionBeforeTheFrameIsHandled()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());
        var mark = rig.Rig.Effects.Count;

        rig.Recv(cli, block: false);

        var names = rig.Rig.Effects.Skip(mark).Select(effect => effect.GetType().Name).ToList();
        var save = names.IndexOf(nameof(SaveSession));
        var send = names.IndexOf(nameof(SendFrame));
        Assert.True(save >= 0 && send > save);
    }

    private static string? Type(SendFrame send) =>
        System.Text.Json.JsonDocument.Parse(send.Payload).RootElement.GetProperty("type").GetString();

    [Fact]
    public void Recv_MessageArrivesDuringTheWait_WakesTheRecvBeforeThePageGetsItsAck()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Recv(cli, block: true, timeoutMs: 20_000);
        var page = rig.Sockets.OpenPage(session);
        rig.Rig.Clear();

        rig.Sockets.Frame(page, SocketRig.Chat("user-message", session, new JsonObject { ["messageId"] = "m-wake", ["body"] = "wake up" }));

        var sends = rig.Rig.EffectsOf<SendFrame>().ToList();
        var delivered = sends.FindIndex(send => send.SocketId == cli && Type(send) == "cli-recv-result");
        var ack = sends.FindIndex(send => send.SocketId == page && Type(send) == "ack");
        Assert.True(delivered >= 0 && ack > delivered);
    }

    private static string TimeoutKeyOf(CliRig rig) =>
        Assert.Single(rig.Timers.Keys, key => key.StartsWith(SocketLimits.RecvTimeoutPrefix, StringComparison.Ordinal));

    [Fact]
    public void Recv_InsertedRowAnnouncedBeforeTheTimeoutFires_IsDeliveredAndTheRecvDoesNotTimeOut()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Recv(cli, block: true, timeoutMs: 20_000);
        var timeout = TimeoutKeyOf(rig);
        var inserted = rig.Store.InsertMessage(session.SessionId, "m-race", "user", "won the race", rig.Rig.Now);

        rig.Rig.Send(inserted);
        rig.Rig.Send(new TimerFired(timeout));
        rig.Absorb();

        Assert.Equal(["delivered"], rig.Outcomes(cli));
        Assert.Equal("won the race", rig.Results(cli)[0].GetProperty("message").GetProperty("body").GetString());
        Assert.Empty(rig.Timers);
    }

    [Fact]
    public void Recv_PageMessageThenTheTimeoutTimer_DeliversInTheInsertionTurnSoTheLateTimerChangesNothing()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Recv(cli, block: true, timeoutMs: 20_000);
        var timeout = TimeoutKeyOf(rig);

        rig.HumanSays(session, "just in time", "m-late");
        rig.Rig.Send(new TimerFired(timeout));

        Assert.Equal(["delivered"], rig.Outcomes(cli));
    }

    [Fact]
    public void Recv_TwoParkedRecvsOfOneSession_TheEarlierRecvClaimsTheRowBeforeThePageGetsItsAck()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var first = rig.Open(session);
        var second = rig.Open(session);
        rig.Recv(first, block: true, timeoutMs: 20_000);
        rig.Recv(second, block: true, timeoutMs: 20_000);
        var page = rig.Sockets.OpenPage(session);
        rig.Rig.Clear();

        rig.Sockets.Frame(page, SocketRig.Chat("user-message", session, new JsonObject { ["messageId"] = "m-two", ["body"] = "one row" }));

        Assert.Equal(["delivered"], rig.Outcomes(first));
        Assert.Empty(rig.Outcomes(second));
        var sends = rig.Rig.EffectsOf<SendFrame>().ToList();
        var delivered = sends.FindIndex(send => send.SocketId == first && Type(send) == "cli-recv-result");
        var ack = sends.FindIndex(send => send.SocketId == page && Type(send) == "ack");
        Assert.True(delivered >= 0 && ack > delivered);
    }

    [Fact]
    public void InsertMessageResult_FirstEffectIsTheMessageStoredRaiseSoTheClaimPrecedesTheAck()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var page = rig.Sockets.OpenPage(session);
        rig.Rig.Clear();

        rig.Sockets.Frame(page, SocketRig.Chat("user-message", session, new JsonObject { ["messageId"] = "m-order", ["body"] = "hello" }));

        var effects = rig.Rig.Effects.ToList();
        var inserted = effects.FindIndex(effect => effect is InsertMessage);
        Assert.True(inserted >= 0);
        var raise = Assert.IsType<Raise>(effects[inserted + 1]);
        Assert.IsType<MessageStored>(raise.Message);
        var ack = effects.FindIndex(effect => effect is SendFrame send && send.SocketId == page && Type(send) == "ack");
        Assert.True(ack > inserted + 1);
    }
}

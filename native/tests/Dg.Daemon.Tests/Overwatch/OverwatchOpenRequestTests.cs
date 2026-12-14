using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Daemon.Sessions;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Overwatch;

public sealed class OverwatchOpenRequestTests : IDisposable
{
    private const int TimeoutMs = 4_000;
    private readonly CliRig _rig = new();
    private readonly SessionRecord _session;
    private readonly long _cli;

    public OverwatchOpenRequestTests()
    {
        _session = _rig.Start("print-agent");
        _cli = _rig.Open(_session);
    }

    public void Dispose() => _rig.Dispose();

    private string RequestIdSentTo(long socket) =>
        _rig.Sockets.Sent(socket).Last(frame => frame.GetProperty("type").GetString() == "overwatch-open").GetProperty("requestId").GetString()!;

    private void Answer(long socket, string requestId, bool ok, string? error = null)
    {
        var extra = new JsonObject { ["requestId"] = requestId, ["ok"] = ok };
        if (error is not null)
            extra["error"] = error;
        _rig.Sockets.Frame(socket, SocketRig.Chat("overwatch-open-result", _session, extra));
        _rig.Absorb();
    }

    private string ErrorOf(long socket) => _rig.Sockets.Sent(socket).Last(frame => frame.GetProperty("type").GetString() == "error").GetProperty("message").GetString()!;

    private bool Answered() => _rig.Sockets.SentTypes(_cli).Contains("cli-overwatch-open-result") || _rig.Sockets.SentTypes(_cli).Contains("error");

    [Fact]
    public void Open_WithNoExtensionSocket_AnswersExtensionNotConnectedAndArmsNoTimer()
    {
        _rig.Send(_cli, "cli-overwatch-open");

        Assert.Equal("extension not connected", ErrorOf(_cli));
        Assert.DoesNotContain(_rig.Timers.Keys, key => key.Contains("overwatch", StringComparison.Ordinal));
    }

    [Fact]
    public void Open_SendsOneOpenFrameWithTheOverwatchSessionToEachExtensionSocket()
    {
        var first = _rig.Sockets.OpenExtension(_session);
        var second = _rig.Sockets.OpenExtension(_session);

        _rig.Send(_cli, "cli-overwatch-open");

        foreach (var socket in new[] { first, second })
        {
            var open = _rig.Sockets.Sent(socket).Single(frame => frame.GetProperty("type").GetString() == "overwatch-open");
            Assert.Equal(ChatFormat.OverwatchSessionId, open.GetProperty("sessionId").GetString());
            Assert.False(string.IsNullOrEmpty(open.GetProperty("requestId").GetString()));
        }
        Assert.Equal(RequestIdSentTo(first), RequestIdSentTo(second));
        Assert.False(Answered());
    }

    [Fact]
    public void OpenResult_FirstOkResolvesTheRequestAndALaterResultChangesNothing()
    {
        var first = _rig.Sockets.OpenExtension(_session);
        var second = _rig.Sockets.OpenExtension(_session);
        _rig.Send(_cli, "cli-overwatch-open");
        var id = RequestIdSentTo(first);

        Answer(first, id, ok: true);
        Answer(second, id, ok: false, error: "late");

        Assert.Equal(1, _rig.Sockets.CountOf(_cli, "cli-overwatch-open-result"));
        Assert.DoesNotContain("error", _rig.Sockets.SentTypes(_cli));
        _rig.Advance(TimeSpan.FromMilliseconds(TimeoutMs));
        Assert.DoesNotContain("error", _rig.Sockets.SentTypes(_cli));
    }

    [Fact]
    public void OpenResult_ErrorWithAnotherTargetLeftKeepsTheRequestOpenThenTheLastErrorResolvesIt()
    {
        var first = _rig.Sockets.OpenExtension(_session);
        var second = _rig.Sockets.OpenExtension(_session);
        _rig.Send(_cli, "cli-overwatch-open");
        var id = RequestIdSentTo(first);

        Answer(first, id, ok: false, error: "no tab");
        Assert.False(Answered());
        Answer(second, id, ok: false, error: "still no tab");

        Assert.Equal("still no tab", ErrorOf(_cli));
    }

    [Fact]
    public void OpenResult_ErrorWithoutAMessage_IsRefusedByTheFrameValidatorAndLeavesTheRequestOpen()
    {
        var extension = _rig.Sockets.OpenExtension(_session);
        _rig.Send(_cli, "cli-overwatch-open");

        Answer(extension, RequestIdSentTo(extension), ok: false);

        Assert.EndsWith("error is required when ok is false", ErrorOf(extension), StringComparison.Ordinal);
        Assert.False(Answered());
    }

    [Fact]
    public void Open_WithNoAnswerForFourThousandMilliseconds_AnswersTheTimeoutText()
    {
        _rig.Sockets.OpenExtension(_session);
        _rig.Send(_cli, "cli-overwatch-open");

        _rig.Advance(TimeSpan.FromMilliseconds(TimeoutMs - 1));
        Assert.False(Answered());
        _rig.Advance(TimeSpan.FromMilliseconds(1));

        Assert.Equal("extension did not complete the open request", ErrorOf(_cli));
    }

    [Fact]
    public void Open_ASocketThatClosesStaysATargetUntilTheTimer()
    {
        var first = _rig.Sockets.OpenExtension(_session);
        var second = _rig.Sockets.OpenExtension(_session);
        _rig.Send(_cli, "cli-overwatch-open");
        var id = RequestIdSentTo(first);
        _rig.Close(second);

        Answer(first, id, ok: false, error: "no tab");

        Assert.False(Answered());
        _rig.Advance(TimeSpan.FromMilliseconds(TimeoutMs));
        Assert.Equal("extension did not complete the open request", ErrorOf(_cli));
    }

    [Fact]
    public void OpenResult_FromASocketThatIsNotAnExtensionPeer_GetsTheBunErrorAndResolvesNothing()
    {
        var extension = _rig.Sockets.OpenExtension(_session);
        var page = _rig.Sockets.OpenPage(_session);
        _rig.Send(_cli, "cli-overwatch-open");
        var id = RequestIdSentTo(extension);

        Answer(page, id, ok: true);

        Assert.Equal("overwatch-open-result is accepted only on the extension socket", ErrorOf(page));
        Assert.False(Answered());
    }

    [Fact]
    public void OpenResult_ForAnUnknownRequestId_IsDroppedWithoutAnyFrame()
    {
        var extension = _rig.Sockets.OpenExtension(_session);
        var before = _rig.Sockets.Sent(extension).Count;

        Answer(extension, "no-such-request", ok: true);

        Assert.Equal(before, _rig.Sockets.Sent(extension).Count);
    }
}

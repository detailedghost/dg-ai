using Dg.Daemon.Wire;
using System.Text;

using System.Text.Json.Nodes;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Sockets;

public sealed class HistoryRequestTests
{
    private const string MinimalPeeked = "{\"seq\":1,\"id\":\"a\",\"role\":\"user\",\"body\":\"\",\"createdAt\":\"2024-01-01T00:00:00.000Z\"}";

    private static int OverheadOf(string sessionId) =>
        Encoding.UTF8.GetByteCount($"{{\"sessionId\":\"{sessionId}\",\"protocolVersion\":1,\"type\":\"history-response\",\"messages\":[]}}");

    private static string Body(char piece, int bytes)
    {
        var width = Encoding.UTF8.GetByteCount(piece.ToString());
        return new string(piece, bytes / width) + new string('a', bytes % width);
    }

    [Fact]
    public void HistoryTailRowLimit_EqualsTheBunFormulaAndTheValuePinnedInTheFixtureManifest()
    {
        var minimum = Encoding.UTF8.GetByteCount(MinimalPeeked) + 1;
        var formula = (int)Math.Ceiling((double)ChatFormat.MaxPayloadBytes / minimum);
        var manifest = WsTranscripts.Load("manifest.json").GetProperty("limits");

        Assert.Equal(SocketLimits.HistoryTailRowLimit, formula);
        Assert.Equal(SocketLimits.HistoryTailRowLimit, manifest.GetProperty("historyTailRowLimit").GetInt32());
    }

    [Fact]
    public void HistoryRequest_AsksTheStoreForTheTailWithTheEmptyResponseOverheadAndTheRowLimit()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);

        rig.Frame(page, SocketRig.Chat("history-request", session));

        var peek = Assert.Single(rig.Rig.EffectsOf<PeekTailForHistory>());
        Assert.Equal(session.SessionId, peek.SessionId);
        Assert.Equal(OverheadOf(session.SessionId), peek.OverheadBytes);
        Assert.Equal(SocketLimits.HistoryTailRowLimit, peek.MaxRows);
    }

    [Fact]
    public void HistoryRequest_OnAnEmptyTranscript_AnswersAnEmptyMessageList()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);

        rig.Frame(page, SocketRig.Chat("history-request", session));

        var frame = rig.Sent(page).Last();
        Assert.Equal("history-response", frame.GetProperty("type").GetString());
        Assert.Equal(0, frame.GetProperty("messages").GetArrayLength());
    }

    [Fact]
    public void HistoryRequest_ReturnsTheRowsInAscendingSequenceOrder()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        for (var i = 1; i <= 3; i++)
            rig.Store.InsertMessage(session.SessionId, $"m-{i}", "user", $"body {i}");

        rig.Frame(page, SocketRig.Chat("history-request", session));

        var messages = rig.Sent(page).Last().GetProperty("messages").EnumerateArray().ToList();
        Assert.Equal(["m-1", "m-2", "m-3"], messages.Select(message => message.GetProperty("id").GetString()));
        Assert.Equal([1, 2, 3], messages.Select(message => message.GetProperty("seq").GetInt32()));
    }

    [Theory]
    [InlineData('€')]
    [InlineData('é')]
    public void HistoryRequest_WithMultiByteBodiesThatStraddleTheBudget_GivesTheCutOfThePeekAndStaysUnderTheFrameCap(char piece)
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        for (var i = 1; i <= 5; i++)
            rig.Store.InsertMessage(session.SessionId, $"m-{i}", "user", Body(piece, ChatFormat.MaxMessageBodyBytes));
        var expected = rig.Store.PeekTailForHistory(session.SessionId, OverheadOf(session.SessionId), SocketLimits.HistoryTailRowLimit);

        rig.Frame(page, SocketRig.Chat("history-request", session));

        var frame = rig.Sent(page).Last();
        var ids = frame.GetProperty("messages").EnumerateArray().Select(message => message.GetProperty("id").GetString()).ToList();
        Assert.Equal(expected.Select(message => message.Id), ids);
        Assert.InRange(ids.Count, 1, 4);
        Assert.True(ids.Count < 5);
        Assert.Equal(["m-5"], ids.TakeLast(1));
        Assert.True(Encoding.UTF8.GetByteCount(frame.GetRawText()) <= ChatFormat.MaxPayloadBytes);
    }

    [Fact]
    public void HistoryRequest_WithManySmallRows_ReturnsThemAllUnderTheRowLimit()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        for (var i = 1; i <= 25; i++)
            rig.Store.InsertMessage(session.SessionId, $"m-{i}", "user", "x");

        rig.Frame(page, SocketRig.Chat("history-request", session));

        var peek = Assert.Single(rig.Rig.EffectsOf<PeekTailForHistory>());
        Assert.Equal(SocketLimits.HistoryTailRowLimit, peek.MaxRows);
        Assert.Equal(25, rig.Sent(page).Last().GetProperty("messages").GetArrayLength());
    }

    [Fact]
    public void HistoryRequest_FromASocketWithoutTheCapability_IsRefusedAndReadsNoStore()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var bare = rig.Open(origin: rig.Rig.LocalOrigin, localPage: true);

        rig.Frame(bare, SocketRig.Chat("history-request", session));

        Assert.Empty(rig.Rig.EffectsOf<PeekTailForHistory>());
        Assert.Equal("error", Assert.Single(rig.Sent(bare)).GetProperty("type").GetString());
    }
}

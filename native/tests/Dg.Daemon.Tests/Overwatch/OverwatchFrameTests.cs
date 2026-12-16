using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Overwatch;

public sealed class OverwatchFrameTests : IDisposable
{
    private readonly CliRig _rig = new();
    private readonly SessionRecord _session;
    private readonly long _cli;
    private readonly long _extension;

    public OverwatchFrameTests()
    {
        _session = _rig.Start("print-agent");
        _cli = _rig.Open(_session);
        _extension = _rig.Sockets.OpenExtension(_session);
    }

    public void Dispose() => _rig.Dispose();

    private static JsonObject Set(string chat, string? stage = "review", JsonObject? extra = null)
    {
        var frame = new JsonObject { ["chat"] = chat, ["task"] = $"task of {chat}", ["kind"] = "chat" };
        if (stage is not null)
            frame["stage"] = stage;
        foreach (var (key, value) in extra ?? new JsonObject())
            frame[key] = value?.DeepClone();
        return frame;
    }

    private JsonElement LastOf(long socket, string type) => _rig.Sockets.Sent(socket).Last(frame => frame.GetProperty("type").GetString() == type);

    private string ErrorOf(long socket) => _rig.Sockets.Sent(socket).Last(frame => frame.GetProperty("type").GetString() == "error").GetProperty("message").GetString()!;

    private int IndexOf(Func<IDaemonEffect, bool> match) => _rig.Rig.Effects.ToList().FindIndex(effect => match(effect));

    [Fact]
    public void Set_NewLane_SendsTheStateToTheExtensionThenNotifiesThenAnswersWithAFreshBoard()
    {
        _rig.Send(_cli, "cli-overwatch-set", Set("print"));

        var state = LastOf(_extension, "overwatch-state");
        Assert.Equal(ChatFormat.OverwatchSessionId, state.GetProperty("sessionId").GetString());
        var lane = state.GetProperty("board").GetProperty("lanes")[0];
        Assert.Equal("print", lane.GetProperty("chat").GetString());
        Assert.Equal("print-agent", lane.GetProperty("publisher").GetString());
        Assert.Equal("review", lane.GetProperty("stage").GetString());
        Assert.Equal(TestStates.Epoch.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'"), lane.GetProperty("updatedAt").GetString());
        var result = LastOf(_cli, "cli-overwatch-mutation-result");
        Assert.Equal("set", result.GetProperty("operation").GetString());
        Assert.Equal(state.GetProperty("board").GetRawText(), result.GetProperty("board").GetRawText());
        var broadcast = IndexOf(effect => effect is SendFrame send && send.SocketId == _extension && Encoding.UTF8.GetString(send.Payload.Span).Contains("overwatch-state", StringComparison.Ordinal));
        var notify = IndexOf(effect => effect is InsertAgentMessage { RecipientIdentity: "overwatch-board" });
        var answer = IndexOf(effect => effect is SendFrame send && send.SocketId == _cli && Encoding.UTF8.GetString(send.Payload.Span).Contains("cli-overwatch-mutation-result", StringComparison.Ordinal));
        Assert.True(broadcast >= 0 && broadcast < notify && notify < answer, $"order was broadcast {broadcast}, notify {notify}, answer {answer}");
    }

    [Fact]
    public void Set_NotifiesTheBoardPublisherWithTheBunBody()
    {
        _rig.Send(_cli, "cli-overwatch-set", Set("print"));

        var notify = Assert.Single(_rig.Rig.Effects.OfType<InsertAgentMessage>(), effect => effect.RecipientIdentity == "overwatch-board");
        Assert.Equal(ChatFormat.OverwatchSessionId, notify.SenderSessionId);
        Assert.Equal("dg-daemon", notify.SenderIdentity);
        Assert.Equal($$$"""{"overwatch":{"event":"board-changed","mutatedBySessionId":"{{{_session.SessionId}}}"}}""", notify.Body);
        Assert.Equal(1, _rig.Count("SELECT COUNT(*) FROM agent_messages WHERE recipient_identity = 'overwatch-board'"));
    }

    [Fact]
    public void Set_ExistingLane_MergesTheUpdateAndClearNextDropsNext()
    {
        _rig.Send(_cli, "cli-overwatch-set", Set("print", extra: new JsonObject { ["next"] = "Approve copy" }));
        _rig.Send(_cli, "cli-overwatch-set", new JsonObject { ["chat"] = "print", ["stage"] = "merge" });
        var merged = LastOf(_cli, "cli-overwatch-mutation-result").GetProperty("board").GetProperty("lanes")[0];
        Assert.Equal("merge", merged.GetProperty("stage").GetString());
        Assert.Equal("Approve copy", merged.GetProperty("next").GetString());

        _rig.Send(_cli, "cli-overwatch-set", new JsonObject { ["chat"] = "print", ["clearNext"] = true });

        var cleared = LastOf(_cli, "cli-overwatch-mutation-result").GetProperty("board").GetProperty("lanes")[0];
        Assert.False(cleared.TryGetProperty("next", out _));
        Assert.Equal("merge", cleared.GetProperty("stage").GetString());
    }

    [Fact]
    public void Set_NewLaneWithoutAStage_AnswersTheBunErrorAndWritesNothing()
    {
        _rig.Send(_cli, "cli-overwatch-set", Set("print", stage: null));

        Assert.Equal("stage is required when creating a new overwatch lane", ErrorOf(_cli));
        Assert.Equal(0, _rig.Count("SELECT COUNT(*) FROM overwatch_lanes"));
        Assert.DoesNotContain("overwatch-state", _rig.Sockets.SentTypes(_extension));
    }

    [Fact]
    public void Set_OnAFullBoard_RefusesANewLaneButStillUpdatesAnExistingOne()
    {
        for (var i = 0; i < ChatFormat.OverwatchMaxLanes; i++)
            _rig.Send(_cli, "cli-overwatch-set", Set($"lane-{i}"));
        Assert.Equal(ChatFormat.OverwatchMaxLanes, _rig.Count("SELECT COUNT(*) FROM overwatch_lanes"));

        _rig.Send(_cli, "cli-overwatch-set", Set("one-too-many"));
        Assert.Equal("overwatch board already has 100 lanes", ErrorOf(_cli));
        Assert.Equal(ChatFormat.OverwatchMaxLanes, _rig.Count("SELECT COUNT(*) FROM overwatch_lanes"));

        _rig.Send(_cli, "cli-overwatch-set", new JsonObject { ["chat"] = "lane-3", ["stage"] = "done" });
        Assert.Equal("cli-overwatch-mutation-result", _rig.Sockets.SentTypes(_cli).Last());
    }

    [Fact]
    public void Remove_ExistingLane_BroadcastsAndAnswersTheBoardWithoutIt()
    {
        _rig.Send(_cli, "cli-overwatch-set", Set("print"));

        _rig.Send(_cli, "cli-overwatch-remove", new JsonObject { ["chat"] = "print" });

        Assert.Empty(LastOf(_extension, "overwatch-state").GetProperty("board").GetProperty("lanes").EnumerateArray());
        var result = LastOf(_cli, "cli-overwatch-mutation-result");
        Assert.Equal("remove", result.GetProperty("operation").GetString());
        Assert.Empty(result.GetProperty("board").GetProperty("lanes").EnumerateArray());
        Assert.Equal(0, _rig.Count("SELECT COUNT(*) FROM overwatch_lanes"));
    }

    [Fact]
    public void Remove_AbsentLane_SendsNoStateAndNoNotificationButStillAnswers()
    {
        _rig.Send(_cli, "cli-overwatch-remove", new JsonObject { ["chat"] = "ghost" });

        Assert.DoesNotContain("overwatch-state", _rig.Sockets.SentTypes(_extension));
        Assert.DoesNotContain(_rig.Rig.Effects.OfType<InsertAgentMessage>(), effect => effect.RecipientIdentity == "overwatch-board");
        Assert.Equal("remove", LastOf(_cli, "cli-overwatch-mutation-result").GetProperty("operation").GetString());
    }

    [Fact]
    public void Merged_AddsOneMergeAndRepeatingTheMrReplacesTheTitle()
    {
        _rig.Send(_cli, "cli-overwatch-merged", new JsonObject { ["mr"] = "!298", ["title"] = "First title" });
        _rig.Send(_cli, "cli-overwatch-merged", new JsonObject { ["mr"] = "!298", ["title"] = "Second title" });

        var merges = LastOf(_cli, "cli-overwatch-mutation-result").GetProperty("board").GetProperty("merges");
        Assert.Equal(1, merges.GetArrayLength());
        Assert.Equal("Second title", merges[0].GetProperty("title").GetString());
        Assert.Equal("merged", LastOf(_cli, "cli-overwatch-mutation-result").GetProperty("operation").GetString());
        Assert.Equal(1, _rig.Count("SELECT COUNT(*) FROM overwatch_merges"));
    }

    [Fact]
    public void Launch_StoresBothTimesAndAnOmittedGoNoGoClearsIt()
    {
        _rig.Send(_cli, "cli-overwatch-launch", new JsonObject { ["goLive"] = "2026-10-24T14:00:00.000Z", ["goNoGo"] = "2026-10-17T14:00:00.000Z" });
        var first = LastOf(_cli, "cli-overwatch-mutation-result").GetProperty("board");
        Assert.Equal("2026-10-24T14:00:00.000Z", first.GetProperty("goLive").GetString());
        Assert.Equal("2026-10-17T14:00:00.000Z", first.GetProperty("goNoGo").GetString());

        _rig.Send(_cli, "cli-overwatch-launch", new JsonObject { ["goLive"] = "2026-10-25T14:00:00.000Z" });

        var second = LastOf(_cli, "cli-overwatch-mutation-result").GetProperty("board");
        Assert.Equal("2026-10-25T14:00:00.000Z", second.GetProperty("goLive").GetString());
        Assert.False(second.TryGetProperty("goNoGo", out _));
        Assert.Equal(1, _rig.Count("SELECT COUNT(*) FROM overwatch_settings"));
    }

    [Fact]
    public void Snapshot_AnswersTheBoardOnTheCliSocketOnly()
    {
        _rig.Send(_cli, "cli-overwatch-set", Set("print"));

        _rig.Send(_cli, "cli-overwatch-snapshot");

        var snapshot = LastOf(_cli, "cli-overwatch-snapshot-result");
        Assert.Equal("print", snapshot.GetProperty("board").GetProperty("lanes")[0].GetProperty("chat").GetString());
        Assert.Equal(1, _rig.Sockets.CountOf(_extension, "overwatch-state"));
    }

    [Fact]
    public void Set_FrameThatFailsTheLaneUpdateCheck_AnswersTheChatFrameValidatorTextAndWritesNothing()
    {
        var frame = new JsonObject { ["type"] = "cli-overwatch-set", ["chat"] = "print", ["task"] = "task of print", ["kind"] = "chat", ["stage"] = "review", ["url"] = "not a url" };

        _rig.Send(_cli, "cli-overwatch-set", Set("print", extra: new JsonObject { ["url"] = "not a url" }));

        Assert.Equal(ChatFrame.Validate(Dg.Core.Json.JsJson.Parse(Encoding.UTF8.GetBytes(frame.ToJsonString()))).Error, ErrorOf(_cli));
        Assert.Contains("cli-overwatch-set", ErrorOf(_cli), StringComparison.Ordinal);
        Assert.Equal(0, _rig.Count("SELECT COUNT(*) FROM overwatch_lanes"));
        Assert.DoesNotContain("cli-overwatch-mutation-result", _rig.Sockets.SentTypes(_cli));
    }

    [Fact]
    public void Set_WhenThePublisherSessionIsNoLongerActive_AnswersTheBunTextAndWritesNothing()
    {
        _rig.ForgetSession(_session);

        _rig.Send(_cli, "cli-overwatch-set", Set("print"));

        Assert.Equal("overwatch publisher session is not active", ErrorOf(_cli));
        Assert.Equal(0, _rig.Count("SELECT COUNT(*) FROM overwatch_lanes"));
    }

    [Fact]
    public void Set_WhenThePublisherSessionIsRetainedButClosed_IsRefusedAndWritesNothing()
    {
        _rig.CloseSession(_session);

        _rig.Send(_cli, "cli-overwatch-set", Set("print"));

        Assert.Equal("overwatch publisher session is not active", ErrorOf(_cli));
        Assert.Equal(0, _rig.Count("SELECT COUNT(*) FROM overwatch_lanes"));
        Assert.DoesNotContain("cli-overwatch-mutation-result", _rig.Sockets.SentTypes(_cli));
    }

    [Fact]
    public void Set_WhenThePublisherSessionIsActive_IsAcceptedAndWritesTheLane()
    {
        _rig.Send(_cli, "cli-overwatch-set", Set("print"));

        Assert.Equal(1, _rig.Count("SELECT COUNT(*) FROM overwatch_lanes"));
        Assert.Contains("cli-overwatch-mutation-result", _rig.Sockets.SentTypes(_cli));
    }

    [Fact]
    public void Set_OnAFullBoardWithAPublisherThatIsNoLongerActive_ChecksThePublisherBeforeTheLaneCap()
    {
        for (var i = 0; i < ChatFormat.OverwatchMaxLanes; i++)
            _rig.Send(_cli, "cli-overwatch-set", Set($"lane-{i}"));
        _rig.ForgetSession(_session);

        _rig.Send(_cli, "cli-overwatch-set", Set("one-too-many"));

        Assert.Equal("overwatch publisher session is not active", ErrorOf(_cli));
    }

    [Fact]
    public void Set_NewLaneWithoutAStageOnAFullBoard_ChecksTheLaneCapBeforeTheProspectiveBoard()
    {
        for (var i = 0; i < ChatFormat.OverwatchMaxLanes; i++)
            _rig.Send(_cli, "cli-overwatch-set", Set($"lane-{i}"));

        _rig.Send(_cli, "cli-overwatch-set", Set("one-too-many", stage: null));

        Assert.Equal("overwatch board already has 100 lanes", ErrorOf(_cli));
    }

    [Fact]
    public void Merged_AfterLocalMidnightInAZoneAheadOfUtc_DropsTheMergeOfTheEarlierLocalDay()
    {
        var plus14 = TimeZoneInfo.CreateCustomTimeZone("plus14", TimeSpan.FromHours(14), "plus14", "plus14");
        var time = new ManualTimeProvider(TestStates.Epoch, plus14);
        using var zoned = new CliRig(time: time);
        var session = zoned.Start("print-agent");
        var cli = zoned.Open(session);
        zoned.Send(cli, "cli-overwatch-merged", new JsonObject { ["mr"] = "!1", ["title"] = "Before local midnight" });
        zoned.Advance(TimeSpan.FromHours(2));

        zoned.Send(cli, "cli-overwatch-merged", new JsonObject { ["mr"] = "!2", ["title"] = "After local midnight" });

        var merges = zoned.Sockets.Sent(cli).Last(frame => frame.GetProperty("type").GetString() == "cli-overwatch-mutation-result").GetProperty("board").GetProperty("merges");
        Assert.Equal(["!2"], merges.EnumerateArray().Select(merge => merge.GetProperty("mr").GetString()!));
        Assert.Equal(1, zoned.Count("SELECT COUNT(*) FROM overwatch_merges"));
        Assert.EndsWith("Z", Assert.Single(RawAt(zoned)), StringComparison.Ordinal);
    }

    private static IReadOnlyList<string> RawAt(CliRig rig)
    {
        using var raw = RawDb.Open(rig.Store.Home.DbPath);
        return [.. RawDb.Rows(raw, "SELECT at FROM overwatch_merges").Select(row => row["at"][2..])];
    }
}

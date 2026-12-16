using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Overwatch;
using Dg.Daemon.Sockets;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Overwatch;

public sealed class OverwatchBoardsTests
{
    private const string Now = "2026-03-14T09:00:00.000Z";

    private static OverwatchLane Lane(string chat, string stage = "ci", string? next = null) =>
        new()
        {
            Chat = chat,
            Task = $"task of {chat}",
            Stage = stage,
            Mr = "!1",
            Eta = "soon",
            Next = next,
            Url = "https://claude.ai/chat/a",
            Kind = "chat",
            Publisher = "old-publisher",
            UpdatedAt = "2026-03-13T09:00:00.000Z",
        };

    private static OverwatchBoard Board(params OverwatchLane[] lanes) => new() { Lanes = lanes, Merges = [] };

    [Fact]
    public void ApplyLaneUpdate_NewLaneWithoutAStage_FailsWithTheBunText()
    {
        var result = OverwatchBoards.ApplyLaneUpdate(null, new OverwatchLaneUpdate("c1"), "pub", Now);

        Assert.False(result.IsOk);
        Assert.Equal("stage is required when creating a new overwatch lane", result.Error);
    }

    [Fact]
    public void ApplyLaneUpdate_NewLane_DefaultsTheTaskToTheChatAndTheKindToChatAndStampsPublisherAndTime()
    {
        var result = OverwatchBoards.ApplyLaneUpdate(null, new OverwatchLaneUpdate("c1") { Stage = "e2e" }, "pub", Now);

        Assert.True(result.IsOk);
        Assert.Equal("c1", result.Value.Task);
        Assert.Equal("chat", result.Value.Kind);
        Assert.Equal("e2e", result.Value.Stage);
        Assert.Equal("pub", result.Value.Publisher);
        Assert.Equal(Now, result.Value.UpdatedAt);
    }

    [Fact]
    public void ApplyLaneUpdate_ExistingLane_KeepsEveryUnsetMemberAndRestampsPublisherAndTime()
    {
        var existing = Lane("c1", next: "ship");

        var result = OverwatchBoards.ApplyLaneUpdate(existing, new OverwatchLaneUpdate("c1") { Stage = "review" }, "pub", Now);

        Assert.Equal(existing with { Stage = "review", Publisher = "pub", UpdatedAt = Now }, result.Value);
    }

    [Fact]
    public void ApplyLaneUpdate_ClearNext_DropsNextEvenWhenTheUpdateAlsoCarriesOne()
    {
        var existing = Lane("c1", next: "ship");

        var cleared = OverwatchBoards.ApplyLaneUpdate(existing, new OverwatchLaneUpdate("c1") { ClearNext = true }, "pub", Now);
        var both = OverwatchBoards.ApplyLaneUpdate(existing, new OverwatchLaneUpdate("c1") { ClearNext = true, Next = "other" }, "pub", Now);
        var replaced = OverwatchBoards.ApplyLaneUpdate(existing, new OverwatchLaneUpdate("c1") { Next = "other" }, "pub", Now);

        Assert.Null(cleared.Value.Next);
        Assert.Null(both.Value.Next);
        Assert.Equal("other", replaced.Value.Next);
    }

    [Fact]
    public void ApplyLaneUpdate_StageThatTheLaneValidatorRefuses_FailsWithTheChatFormatText()
    {
        var result = OverwatchBoards.ApplyLaneUpdate(null, new OverwatchLaneUpdate("c1") { Stage = "bogus" }, "pub", Now);

        Assert.False(result.IsOk);
        Assert.False(string.IsNullOrEmpty(result.Error));
    }

    [Fact]
    public void Prospective_Set_PutsTheLaneFirstAndDropsItsPreviousPosition()
    {
        var board = Board(Lane("a"), Lane("b"), Lane("c"));

        var result = OverwatchBoards.Prospective(board, new CliOverwatchSetFrame(new OverwatchLaneUpdate("b") { Stage = "done" }), "pub", Now);

        Assert.Equal(["b", "a", "c"], result.Value.Lanes.Select(lane => lane.Chat));
        Assert.Equal("done", result.Value.Lanes[0].Stage);
    }

    [Fact]
    public void Prospective_SetOfANewLaneWithoutAStage_PassesTheLaneFailure()
    {
        var result = OverwatchBoards.Prospective(Board(Lane("a")), new CliOverwatchSetFrame(new OverwatchLaneUpdate("z")), "pub", Now);

        Assert.Equal(OverwatchBoards.StageRequired, result.Error);
    }

    [Fact]
    public void Prospective_Remove_DropsTheLaneAndKeepsTheOrderOfTheRest()
    {
        var board = Board(Lane("a"), Lane("b"), Lane("c"));

        var result = OverwatchBoards.Prospective(board, new CliOverwatchRemoveFrame("b"), "pub", Now);

        Assert.Equal(["a", "c"], result.Value.Lanes.Select(lane => lane.Chat));
    }

    [Fact]
    public void Prospective_Merged_PutsTheMergeFirstReplacesTheSameMrAndCapsTheList()
    {
        var merges = Enumerable.Range(0, ChatFormat.OverwatchMaxMerges).Select(i => new OverwatchMerge { Mr = $"!{i}", Title = "t", At = "2026-03-01T00:00:00.000Z" }).ToList();
        var board = new OverwatchBoard { Lanes = [], Merges = merges };

        var fresh = OverwatchBoards.Prospective(board, new CliOverwatchMergedFrame("!new", "title"), "pub", Now).Value;
        var repeat = OverwatchBoards.Prospective(board, new CliOverwatchMergedFrame("!3", "retitled"), "pub", Now).Value;

        Assert.Equal(ChatFormat.OverwatchMaxMerges, fresh.Merges.Count);
        Assert.Equal(("!new", Now), (fresh.Merges[0].Mr, fresh.Merges[0].At));
        Assert.DoesNotContain(fresh.Merges, merge => merge.Mr == $"!{ChatFormat.OverwatchMaxMerges - 1}");
        Assert.Equal(ChatFormat.OverwatchMaxMerges, repeat.Merges.Count);
        Assert.Single(repeat.Merges, merge => merge.Mr == "!3");
        Assert.Equal("retitled", repeat.Merges[0].Title);
    }

    [Fact]
    public void Prospective_Launch_SetsGoLiveAndClearsAnOmittedGoNoGo()
    {
        var board = Board() with { GoLive = "old", GoNoGo = "old-go" };

        var both = OverwatchBoards.Prospective(board, new CliOverwatchLaunchFrame("new", "go"), "pub", Now).Value;
        var omitted = OverwatchBoards.Prospective(board, new CliOverwatchLaunchFrame("new", null), "pub", Now).Value;

        Assert.Equal(("new", "go"), (both.GoLive, both.GoNoGo));
        Assert.Equal("new", omitted.GoLive);
        Assert.Null(omitted.GoNoGo);
    }

    [Fact]
    public void Prospective_FrameThatDoesNotChangeTheBoard_Throws()
    {
        Assert.Throws<ArgumentException>(() => OverwatchBoards.Prospective(Board(), new CliOverwatchSnapshotFrame(), "pub", Now));
    }

    [Fact]
    public void ValidationError_BoardWithinTheLimits_IsNull()
    {
        Assert.Null(OverwatchBoards.ValidationError(Board(Lane("a"))));
    }

    [Fact]
    public void ValidationError_BoardOverTheLaneCap_NamesTheLaneLimit()
    {
        var lanes = Enumerable.Range(0, ChatFormat.OverwatchMaxLanes + 1).Select(i => Lane($"c{i}")).ToArray();

        var error = OverwatchBoards.ValidationError(Board(lanes));

        Assert.Equal($"chat frame.board.lanes must contain at most {ChatFormat.OverwatchMaxLanes} entries", error);
    }

    [Fact]
    public void Find_ReturnsTheLaneOfTheChatOrNull()
    {
        var board = Board(Lane("a"), Lane("b"));

        Assert.Equal("b", OverwatchBoards.Find(board, "b")!.Chat);
        Assert.Null(OverwatchBoards.Find(board, "zz"));
    }
}

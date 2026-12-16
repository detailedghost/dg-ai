using Dg.Core.Json;
using Dg.Daemon.Sockets;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Overwatch;

/// <summary>applyOverwatchLaneUpdate, prospectiveBoard and validateProspectiveBoard of the Bun daemon.</summary>
public static class OverwatchBoards
{
    public const string StageRequired = "stage is required when creating a new overwatch lane";

    public static WireResult<OverwatchLane> ApplyLaneUpdate(OverwatchLane? existing, OverwatchLaneUpdate update, string publisher, string updatedAt)
    {
        ArgumentNullException.ThrowIfNull(update);
        if (existing is null && update.Stage is null)
            return WireResult<OverwatchLane>.Fail(StageRequired);
        var lane = new OverwatchLane
        {
            Chat = update.Chat,
            Task = update.Task ?? existing?.Task ?? update.Chat,
            Stage = update.Stage ?? existing!.Stage,
            Mr = update.Mr ?? existing?.Mr,
            Eta = update.Eta ?? existing?.Eta,
            Next = update.ClearNext == true ? null : update.Next ?? existing?.Next,
            Url = update.Url ?? existing?.Url,
            Kind = update.Kind ?? existing?.Kind ?? "chat",
            Publisher = publisher,
            UpdatedAt = updatedAt,
        };
        var checkedLane = ChatFormat.ValidateOverwatchLane(Tree(writer => OverwatchFrames.WriteLaneTo(writer, lane)));
        return checkedLane.IsOk ? WireResult<OverwatchLane>.Ok(lane) : WireResult<OverwatchLane>.Fail(checkedLane.Error!);
    }

    public static WireResult<OverwatchBoard> Prospective(OverwatchBoard board, ACliFrame frame, string publisher, string now)
    {
        ArgumentNullException.ThrowIfNull(board);
        switch (frame)
        {
            case CliOverwatchSetFrame set:
                var lane = ApplyLaneUpdate(Find(board, set.Update.Chat), set.Update, publisher, now);
                if (!lane.IsOk)
                    return WireResult<OverwatchBoard>.Fail(lane.Error!);
                return WireResult<OverwatchBoard>.Ok(board with { Lanes = [lane.Value, .. Without(board.Lanes, set.Update.Chat)] });
            case CliOverwatchRemoveFrame remove:
                return WireResult<OverwatchBoard>.Ok(board with { Lanes = Without(board.Lanes, remove.Chat) });
            case CliOverwatchMergedFrame merged:
                List<OverwatchMerge> merges = [new OverwatchMerge { Mr = merged.Mr, Title = merged.Title, At = now }];
                foreach (var merge in board.Merges)
                {
                    if (merge.Mr != merged.Mr)
                        merges.Add(merge);
                }
                if (merges.Count > ChatFormat.OverwatchMaxMerges)
                    merges.RemoveRange(ChatFormat.OverwatchMaxMerges, merges.Count - ChatFormat.OverwatchMaxMerges);
                return WireResult<OverwatchBoard>.Ok(board with { Merges = merges });
            case CliOverwatchLaunchFrame launch:
                return WireResult<OverwatchBoard>.Ok(board with { GoLive = launch.GoLive, GoNoGo = launch.GoNoGo });
            default:
                throw new ArgumentException($"{frame.GetType().Name} does not change the overwatch board", nameof(frame));
        }
    }

    /// <summary>The validateChatFrame text of an overwatch-state frame that would carry <paramref name="board"/>, or null.</summary>
    public static string? ValidationError(OverwatchBoard board)
    {
        var frame = JsJson.Parse(OverwatchFrames.State(board));
        var validated = ChatFrame.Validate(frame);
        return validated.IsOk ? null : validated.Error;
    }

    public static OverwatchLane? Find(OverwatchBoard board, string chat)
    {
        ArgumentNullException.ThrowIfNull(board);
        foreach (var lane in board.Lanes)
        {
            if (lane.Chat == chat)
                return lane;
        }
        return null;
    }

    private static List<OverwatchLane> Without(IReadOnlyList<OverwatchLane> lanes, string chat)
    {
        var kept = new List<OverwatchLane>(lanes.Count);
        foreach (var lane in lanes)
        {
            if (lane.Chat != chat)
                kept.Add(lane);
        }
        return kept;
    }

    private static JsValue Tree(Action<JsJsonWriter> write)
    {
        var buffer = new System.Buffers.ArrayBufferWriter<byte>(256);
        write(new JsJsonWriter(buffer));
        return JsJson.Parse(buffer.WrittenSpan);
    }
}

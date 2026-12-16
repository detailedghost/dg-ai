using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Sockets;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Overwatch;

public sealed record OverwatchLaneUpdate(string Chat)
{
    public string? Task { get; init; }

    public string? Stage { get; init; }

    public string? Mr { get; init; }

    public string? Eta { get; init; }

    public string? Next { get; init; }

    public string? Url { get; init; }

    public string? Kind { get; init; }

    public bool? ClearNext { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Stage = ").Append(Stage).Append(", Kind = ").Append(Kind).Append(", ClearNext = ").Append(ClearNext);
        return true;
    }
}

public sealed record CliOverwatchSetFrame(OverwatchLaneUpdate Update) : ACliFrame;

public sealed record CliOverwatchRemoveFrame(string Chat) : ACliFrame
{
    protected override bool PrintMembers(StringBuilder builder) => false;
}

public sealed record CliOverwatchMergedFrame(string Mr, string Title) : ACliFrame
{
    protected override bool PrintMembers(StringBuilder builder) => false;
}

public sealed record CliOverwatchLaunchFrame(string GoLive, string? GoNoGo) : ACliFrame;

public sealed record CliOverwatchOpenFrame : ACliFrame;

public sealed record CliOverwatchSnapshotFrame : ACliFrame;

/// <summary>The cli-overwatch-* arms of parseCliFrame: a frame that fails gives null and falls to the chat frame validator.</summary>
internal static class OverwatchCli
{
    private static readonly string[] SetKeys = ["type", "chat", "task", "stage", "mr", "eta", "next", "url", "kind", "clearNext"];
    private static readonly string[] RemoveKeys = ["type", "chat"];
    private static readonly string[] MergedKeys = ["type", "mr", "title"];
    private static readonly string[] LaunchKeys = ["type", "goLive", "goNoGo"];
    private static readonly string[] BareKeys = ["type"];

    public static ACliFrame? Read(string type, JsValue parsed) =>
        type switch
        {
            "cli-overwatch-set" => Set(parsed),
            "cli-overwatch-remove" => Remove(parsed),
            "cli-overwatch-merged" => Merged(parsed),
            "cli-overwatch-launch" => Launch(parsed),
            "cli-overwatch-open" => OnlyKeys(parsed, BareKeys) ? new CliOverwatchOpenFrame() : null,
            "cli-overwatch-snapshot" => OnlyKeys(parsed, BareKeys) ? new CliOverwatchSnapshotFrame() : null,
            _ => null,
        };

    private static bool OnlyKeys(JsValue value, string[] allowed)
    {
        foreach (var (key, _) in value.Properties)
        {
            if (key != "protocolVersion" && Array.IndexOf(allowed, key) < 0)
                return false;
        }
        return true;
    }

    private static JsValue? Member(JsValue value, string name) => value.TryGetProperty(name, out var member) ? member : null;

    private static string? Text(JsValue value, string name) => Member(value, name) is { Kind: JsKind.String } text ? text.AsString() : null;

    private static CliOverwatchSetFrame? Set(JsValue parsed)
    {
        if (!OnlyKeys(parsed, SetKeys) || !ChatFormat.ValidateOverwatchLaneUpdate(parsed, "cli-overwatch-set").IsOk)
            return null;
        return new CliOverwatchSetFrame(
            new OverwatchLaneUpdate(Text(parsed, "chat")!)
            {
                Task = Text(parsed, "task"),
                Stage = Text(parsed, "stage"),
                Mr = Text(parsed, "mr"),
                Eta = Text(parsed, "eta"),
                Next = Text(parsed, "next"),
                Url = Text(parsed, "url"),
                Kind = Text(parsed, "kind"),
                ClearNext = Member(parsed, "clearNext") is { Kind: JsKind.Boolean } flag ? flag.AsBoolean() : null,
            }
        );
    }

    private static CliOverwatchRemoveFrame? Remove(JsValue parsed) =>
        OnlyKeys(parsed, RemoveKeys) && WireCheck.TextMax(Member(parsed, "chat"), "overwatch action.chat", 40, nonEmpty: true) is null
            ? new CliOverwatchRemoveFrame(Text(parsed, "chat")!)
            : null;

    private static CliOverwatchMergedFrame? Merged(JsValue parsed) =>
        OnlyKeys(parsed, MergedKeys)
        && WireCheck.TextMax(Member(parsed, "mr"), "overwatch merge.mr", ChatFormat.OverwatchMrMaxLength, nonEmpty: true) is null
        && WireCheck.TextMax(Member(parsed, "title"), "overwatch merge.title", ChatFormat.OverwatchMergeTitleMaxLength, nonEmpty: true) is null
            ? new CliOverwatchMergedFrame(Text(parsed, "mr")!, Text(parsed, "title")!)
            : null;

    private static CliOverwatchLaunchFrame? Launch(JsValue parsed)
    {
        if (!OnlyKeys(parsed, LaunchKeys) || ChatFormat.IsoError(Member(parsed, "goLive"), "cli-overwatch-launch.goLive") is not null)
            return null;
        var goNoGo = Member(parsed, "goNoGo");
        if (goNoGo is not null && ChatFormat.IsoError(goNoGo, "cli-overwatch-launch.goNoGo") is not null)
            return null;
        return new CliOverwatchLaunchFrame(Text(parsed, "goLive")!, goNoGo?.AsString());
    }
}

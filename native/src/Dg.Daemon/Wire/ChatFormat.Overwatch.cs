using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public static partial class ChatFormat
{
    private static readonly string[] Stages = ["review", "ci", "e2e", "merge", "done"];
    private static readonly string[] LaneKinds = ["chat", "background"];
    private static readonly string[] Actions = ["reply", "approve", "reject"];

    private static readonly JsValue PlaceholderTask = JsJson.Parse("\"placeholder\""u8);
    private static readonly JsValue DefaultStage = JsJson.Parse("\"review\""u8);
    private static readonly JsValue DefaultKind = JsJson.Parse("\"chat\""u8);
    private static readonly JsValue ProbePublisher = JsJson.Parse("\"validator\""u8);
    private static readonly JsValue EpochTimestamp = JsJson.Parse("\"1970-01-01T00:00:00.000Z\""u8);

    internal static string? IsoError(JsValue? value, string path)
    {
        if (WireCheck.Text(value, path, nonEmpty: true) is { } error)
            return error;
        var text = value!.AsString();
        var failure = $"{path} must be an ISO timestamp with a timezone";
        if (!TryIso(text, out var year, out var month, out var day, out var hour, out var minute, out var second, out var offsetHour, out var offsetMinute))
            return failure;
        var leapYear = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
        var daysInMonth = month switch
        {
            2 => leapYear ? 29 : 28,
            4 or 6 or 9 or 11 => 30,
            >= 1 and <= 12 => 31,
            _ => 0,
        };
        if (
            daysInMonth == 0
            || day < 1
            || day > daysInMonth
            || hour > 23
            || minute > 59
            || second > 59
            || offsetHour > 14
            || offsetMinute > 59
            || (offsetHour == 14 && offsetMinute != 0)
        )
            return failure;
        return null;
    }

    internal static string? LaneError(JsValue? value, string path)
    {
        if (WireCheck.Record(value, path) is { } error)
            return error;
        return LaneFields(
            WireCheck.Get(value!, "chat"),
            WireCheck.Get(value!, "task"),
            WireCheck.Get(value!, "stage"),
            WireCheck.Get(value!, "mr"),
            WireCheck.Get(value!, "eta"),
            WireCheck.Get(value!, "next"),
            WireCheck.Get(value!, "url"),
            WireCheck.Get(value!, "kind"),
            WireCheck.Get(value!, "publisher"),
            WireCheck.Get(value!, "updatedAt"),
            path
        );
    }

    internal static string? LaneUpdateError(JsValue? value, string path)
    {
        if (WireCheck.Record(value, path) is { } error)
            return error;
        if (
            LaneFields(
                WireCheck.Get(value!, "chat"),
                WireCheck.Get(value!, "task") ?? PlaceholderTask,
                WireCheck.Get(value!, "stage") ?? DefaultStage,
                WireCheck.Get(value!, "mr"),
                WireCheck.Get(value!, "eta"),
                WireCheck.Get(value!, "next"),
                WireCheck.Get(value!, "url"),
                WireCheck.Get(value!, "kind") ?? DefaultKind,
                ProbePublisher,
                EpochTimestamp,
                path
            ) is { } laneError
        )
            return laneError;
        var clearNext = WireCheck.Get(value!, "clearNext");
        if (clearNext is not null && clearNext.Kind != JsKind.Boolean)
            return $"{path}.clearNext must be a boolean";
        if (WireCheck.Get(value!, "next") is not null && clearNext is { Kind: JsKind.Boolean } flag && flag.AsBoolean())
            return $"{path}.next and {path}.clearNext cannot be used together";
        return null;
    }

    internal static string? MergeError(JsValue? value, string path)
    {
        if (WireCheck.Record(value, path) is { } error)
            return error;
        return WireCheck.TextMax(WireCheck.Get(value!, "mr"), $"{path}.mr", OverwatchMrMaxLength, nonEmpty: true)
            ?? WireCheck.TextMax(WireCheck.Get(value!, "title"), $"{path}.title", OverwatchMergeTitleMaxLength, nonEmpty: true)
            ?? IsoError(WireCheck.Get(value!, "at"), $"{path}.at");
    }

    internal static string? ActionError(JsValue? value, string path)
    {
        if (WireCheck.Record(value, path) is { } error)
            return error;
        if (
            (WireCheck.TextMax(WireCheck.Get(value!, "chat"), $"{path}.chat", 40, nonEmpty: true)
                ?? WireCheck.OneOf(WireCheck.Get(value!, "action"), $"{path}.action", Actions))
            is { } head
        )
            return head;
        var note = WireCheck.Get(value!, "note");
        if (note is not null && WireCheck.TextMax(note, $"{path}.note", 2_000) is { } noteError)
            return noteError;
        var action = WireCheck.Get(value!, "action")!.AsString();
        if (action == "reject" && (note is not { Kind: JsKind.String } || JsText.IsBlank(note.AsString())))
            return $"{path}.note must be a non-empty string for reject";
        return null;
    }

    internal static string? BoardError(JsValue? value, string path)
    {
        if (WireCheck.Record(value, path) is { } error)
            return error;
        foreach (var field in (ReadOnlySpan<string>)["goLive", "goNoGo"])
        {
            if (WireCheck.Get(value!, field) is { } stamp && IsoError(stamp, $"{path}.{field}") is { } stampError)
                return stampError;
        }
        var lanes = WireCheck.Get(value!, "lanes");
        if (lanes is not { Kind: JsKind.Array })
            return $"{path}.lanes must be an array";
        if (lanes.Items.Count > OverwatchMaxLanes)
            return $"{path}.lanes must contain at most {OverwatchMaxLanes} entries";
        for (var i = 0; i < lanes.Items.Count; i++)
        {
            if (LaneError(lanes.Items[i], $"{path}.lanes[{i}]") is { } laneError)
                return laneError;
        }
        var merges = WireCheck.Get(value!, "merges");
        if (merges is not { Kind: JsKind.Array })
            return $"{path}.merges must be an array";
        if (merges.Items.Count > OverwatchMaxMerges)
            return $"{path}.merges must contain at most {OverwatchMaxMerges} entries";
        for (var i = 0; i < merges.Items.Count; i++)
        {
            if (MergeError(merges.Items[i], $"{path}.merges[{i}]") is { } mergeError)
                return mergeError;
        }
        return null;
    }

    private static string? LaneFields(
        JsValue? chat,
        JsValue? task,
        JsValue? stage,
        JsValue? mr,
        JsValue? eta,
        JsValue? next,
        JsValue? url,
        JsValue? kind,
        JsValue? publisher,
        JsValue? updatedAt,
        string path
    )
    {
        if (
            (WireCheck.TextMax(chat, $"{path}.chat", 40, nonEmpty: true)
                ?? WireCheck.TextMax(task, $"{path}.task", 80, nonEmpty: true)
                ?? WireCheck.OneOf(stage, $"{path}.stage", Stages)
                ?? (mr is null ? null : WireCheck.TextMax(mr, $"{path}.mr", OverwatchMrMaxLength, nonEmpty: true))
                ?? (eta is null ? null : WireCheck.TextMax(eta, $"{path}.eta", OverwatchEtaMaxLength, nonEmpty: true))
                ?? (next is null ? null : WireCheck.TextMax(next, $"{path}.next", OverwatchNextMaxLength, nonEmpty: true)))
            is { } head
        )
            return head;
        if (url is not null)
        {
            if (WireCheck.TextMax(url, $"{path}.url", OverwatchUrlMaxLength, nonEmpty: true) is { } urlError)
                return urlError;
            if (!url.AsString().StartsWith("https://claude.ai/", StringComparison.Ordinal))
                return $"{path}.url must start with \"https://claude.ai/\"";
        }
        return WireCheck.OneOf(kind, $"{path}.kind", LaneKinds)
            ?? WireCheck.TextMax(publisher, $"{path}.publisher", 128, nonEmpty: true)
            ?? IsoError(updatedAt, $"{path}.updatedAt");
    }

    private static bool TryIso(
        string text,
        out int year,
        out int month,
        out int day,
        out int hour,
        out int minute,
        out int second,
        out int offsetHour,
        out int offsetMinute
    )
    {
        year = month = day = hour = minute = second = offsetHour = offsetMinute = 0;
        var at = 0;
        if (
            !Digits(text, ref at, 4, out year)
            || !Literal(text, ref at, '-')
            || !Digits(text, ref at, 2, out month)
            || !Literal(text, ref at, '-')
            || !Digits(text, ref at, 2, out day)
            || !Literal(text, ref at, 'T')
            || !Digits(text, ref at, 2, out hour)
            || !Literal(text, ref at, ':')
            || !Digits(text, ref at, 2, out minute)
            || !Literal(text, ref at, ':')
            || !Digits(text, ref at, 2, out second)
        )
            return false;
        if (Literal(text, ref at, '.'))
        {
            var start = at;
            while (at < text.Length && at - start < 3 && WireScan.IsDigit(text[at]))
                at++;
            if (at == start)
                return false;
        }
        if (Literal(text, ref at, 'Z'))
            return at == text.Length;
        if (at >= text.Length || text[at] is not ('+' or '-'))
            return false;
        at++;
        return Digits(text, ref at, 2, out offsetHour)
            && Literal(text, ref at, ':')
            && Digits(text, ref at, 2, out offsetMinute)
            && at == text.Length;
    }

    private static bool Literal(string text, ref int at, char expected)
    {
        if (at >= text.Length || text[at] != expected)
            return false;
        at++;
        return true;
    }

    private static bool Digits(string text, ref int at, int count, out int value)
    {
        value = 0;
        if (at + count > text.Length)
            return false;
        for (var i = 0; i < count; i++)
        {
            var c = text[at + i];
            if (!WireScan.IsDigit(c))
                return false;
            value = (value * 10) + (c - '0');
        }
        at += count;
        return true;
    }
}

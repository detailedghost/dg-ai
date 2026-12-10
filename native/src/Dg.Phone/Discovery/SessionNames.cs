using System.Globalization;
using System.Text;
using System.Text.Json;
using Dg.Phone.Receive;

namespace Dg.Phone.Discovery;

public sealed record SessionNameInput(
    string Runtime,
    string? Id = null,
    IReadOnlyList<string?>? Titles = null,
    string? Label = null,
    string? Prompt = null,
    bool BareWordIsPrompt = false
);

public static class SessionNames
{
    public const int TitleMaxWords = 6;

    private const double MaxSeconds = 9.2e18;

    private const int PromptSliceMin = 8;
    private const int FallbackIdMin = 4;
    private const int FallbackIdChars = 12;
    private const int SlugMax = 32;
    private const string AsciiOrder =
        " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789aAbBcCdDeEfFgGhHiIjJkKlLmMnNoOpPqQrRsStTuUvVwWxXyYzZ";

    private static readonly sbyte[] Primary = BuildPrimary();

    public static string? SlugHandle(string? name)
    {
        var text = JsText.TrimmedOrNull(name) is { } trimmed ? JsText.Lower(trimmed) : null;
        if (text is null || IsUnnamed(text))
            return null;
        var slugged = Slugify(text);
        if (slugged.Length > SlugMax)
            slugged = slugged[..SlugMax];
        slugged = slugged.TrimEnd('-');
        return HandleRules.IsHandle(slugged) ? slugged : null;
    }

    public static bool SlugDropsText(string name, string handle) =>
        !string.Equals(Slugify(JsText.Lower(JsText.Trim(name))), handle, StringComparison.Ordinal);

    public static string? FallbackHandle(string runtime, string? id, IReadOnlySet<string> used)
    {
        var compact = Compact(JsText.TrimmedOrNull(id) is { } trimmed ? JsText.Lower(trimmed) : "");
        if (compact.Length < FallbackIdMin)
            return null;
        for (var length = Math.Min(FallbackIdChars, compact.Length); length <= compact.Length; length++)
        {
            var handle = $"{runtime}-{compact[..length]}";
            if (handle.Length > SlugMax)
                return null;
            if (HandleRules.IsHandle(handle) && !used.Contains(handle))
                return handle;
        }
        return null;
    }

    public static string? Choose(SessionNameInput input)
    {
        ArgumentNullException.ThrowIfNull(input);
        var prompt = JsText.TrimmedOrNull(input.Prompt);
        var rejectedPrompt = false;
        if (input.Titles is { } titles)
        {
            foreach (var candidate in titles)
            {
                if (JsText.TrimmedOrNull(candidate) is null)
                    continue;
                if (UsableTitle(candidate, prompt, false) is { } title)
                    return title;
                if (!IsPlaceholder(candidate))
                    rejectedPrompt = true;
            }
        }
        if (JsText.TrimmedOrNull(input.Label) is not null)
        {
            if (UsableTitle(input.Label, prompt, input.BareWordIsPrompt) is { } label)
                return label;
            if (!IsPlaceholder(input.Label))
                rejectedPrompt = true;
        }
        return rejectedPrompt ? FallbackHandle(input.Runtime, input.Id, new HashSet<string>()) : null;
    }

    public static bool IsPlaceholder(string? value) =>
        JsText.TrimmedOrNull(value) is { } text && IsUnnamed(JsText.Lower(text));

    public static long? ActivitySeconds(JsonElement value, TimeZoneInfo local)
    {
        switch (value.ValueKind)
        {
            case JsonValueKind.Number:
                if (!value.TryGetDouble(out var number) || !double.IsFinite(number) || number <= 0)
                    return null;
                var seconds = number > 10_000_000_000d ? Math.Floor(number / 1000) : Math.Floor(number);
                return seconds > 0 ? (long)Math.Min(seconds, MaxSeconds) : null;
            case JsonValueKind.String:
                if (JsText.TrimmedOrNull(JsText.Str(value)) is not { } text)
                    return null;
                if (IsoTime.ParseMilliseconds(text, local) is not { } millis)
                    return null;
                var floored = Math.DivRem(millis, 1000L, out var rest);
                if (rest < 0)
                    floored--;
                return floored > 0 ? floored : null;
            default:
                return null;
        }
    }

    public static long? LatestTime(long? left, long? right) =>
        left is null ? right
        : right is null ? left
        : Math.Max(left.Value, right.Value);

    public static List<string> TailLines(string text, int maxLines)
    {
        List<string> lines = [];
        if (maxLines <= 0)
            return lines;
        var stop = text.Length;
        while (stop >= 0 && lines.Count < maxLines)
        {
            var start = stop == 0 ? 0 : text.LastIndexOf('\n', stop - 1) + 1;
            var end = stop < text.Length && stop > start && text[stop - 1] == '\r' ? stop - 1 : stop;
            if (JsText.IsBlank(text.AsSpan(start, end - start)) == false)
                lines.Add(text[start..end]);
            if (start == 0)
                break;
            stop = start - 1;
        }
        lines.Reverse();
        return lines;
    }

    public static int Collate(string left, string right)
    {
        if (!AllRanked(left) || !AllRanked(right))
            return Math.Sign(string.CompareOrdinal(left, right));
        var shared = Math.Min(left.Length, right.Length);
        for (var i = 0; i < shared; i++)
        {
            var l = Primary[left[i]];
            var r = Primary[right[i]];
            if (l != r)
                return l < r ? -1 : 1;
        }
        if (left.Length != right.Length)
            return left.Length < right.Length ? -1 : 1;
        for (var i = 0; i < shared; i++)
        {
            if (left[i] != right[i])
                return char.IsAsciiLetterLower(left[i]) ? -1 : 1;
        }
        return 0;
    }

    private static bool AllRanked(string text)
    {
        foreach (var c in text)
        {
            if (Rank(c) < 0)
                return false;
        }
        return true;
    }

    private static int Rank(char c) => c < Primary.Length ? Primary[c] : -1;

    private static sbyte[] BuildPrimary()
    {
        var table = new sbyte[128];
        Array.Fill(table, (sbyte)-1);
        sbyte rank = 0;
        for (var i = 0; i < AsciiOrder.Length; i++)
        {
            var c = AsciiOrder[i];
            if (char.IsAsciiLetterUpper(c))
            {
                table[c] = table[char.ToLowerInvariant(c)];
                continue;
            }
            table[c] = rank++;
        }
        return table;
    }

    private static bool IsUnnamed(string lowered) => lowered is "agent" or "default";

    private static string Slugify(string lowered)
    {
        var builder = new StringBuilder(lowered.Length);
        var separator = false;
        foreach (var c in lowered)
        {
            if (c is >= 'a' and <= 'z' or >= '0' and <= '9')
            {
                if (separator && builder.Length > 0)
                    builder.Append('-');
                separator = false;
                builder.Append(c);
            }
            else
            {
                separator = true;
            }
        }
        return builder.ToString();
    }

    private static string Compact(string lowered)
    {
        var builder = new StringBuilder(lowered.Length);
        foreach (var c in lowered)
        {
            if (c is >= 'a' and <= 'z' or >= '0' and <= '9')
                builder.Append(c);
        }
        return builder.ToString();
    }

    private static string? UsableTitle(string? value, string? prompt, bool bareWordIsPrompt)
    {
        if (JsText.TrimmedOrNull(value) is not { } text)
            return null;
        if (prompt is not null && string.Equals(text, prompt, StringComparison.Ordinal))
            return null;
        if (prompt is not null && IsPromptSlice(text, prompt))
            return null;
        if (bareWordIsPrompt && IsBarePromptWord(text))
            return null;
        if (JsText.WordCount(text) > TitleMaxWords)
            return null;
        if (SlugHandle(text) is not { } handle)
            return null;
        return SlugDropsText(text, handle) ? null : text;
    }

    private static bool IsBarePromptWord(string text)
    {
        if (text.Length == 0 || text[0] is not (>= 'a' and <= 'z'))
            return false;
        foreach (var c in text)
        {
            if (c is not (>= 'a' and <= 'z' or >= '0' and <= '9'))
                return false;
        }
        return true;
    }

    private static bool IsPromptSlice(string text, string prompt) =>
        text.Length < prompt.Length
        && text.Length >= PromptSliceMin
        && prompt.StartsWith(text, StringComparison.Ordinal);
}

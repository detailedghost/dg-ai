using System.Globalization;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Jobs.Cron;

internal enum CronPart
{
    Second,
    Minute,
    Hour,
    Day,
    Month,
    DayOfWeek,
    Year,
    NearestWeekdays,
}

/// <summary>A hand port of the CronPattern parser of croner 11.0.1 with its default options.</summary>
internal sealed class CronPattern
{
    public const int AllWeekdays = 63;
    private const int LastWeekdayBit = 32;
    private static readonly int[] NthBits = [1, 2, 4, 8, 16];

    private static readonly (string Name, string Value)[] DayNames =
        [("-sun", "-7"), ("sun", "0"), ("mon", "1"), ("tue", "2"), ("wed", "3"), ("thu", "4"), ("fri", "5"), ("sat", "6")];

    private static readonly (string Name, string Value)[] MonthNames =
    [
        ("jan", "1"), ("feb", "2"), ("mar", "3"), ("apr", "4"), ("may", "5"), ("jun", "6"),
        ("jul", "7"), ("aug", "8"), ("sep", "9"), ("oct", "10"), ("nov", "11"), ("dec", "12"),
    ];

    private static readonly (string Name, string Pattern)[] Nicknames =
    [
        ("@yearly", "0 0 1 1 *"), ("@annually", "0 0 1 1 *"), ("@monthly", "0 0 1 * *"), ("@weekly", "0 0 * * SUN"),
        ("@daily", "0 0 * * *"), ("@midnight", "0 0 * * *"), ("@hourly", "0 * * * *"),
    ];

    private string _pattern;

    private CronPattern(string pattern)
    {
        _pattern = pattern;
        Parse();
    }

    public int[] Second { get; } = new int[60];

    public int[] Minute { get; } = new int[60];

    public int[] Hour { get; } = new int[24];

    public int[] Day { get; } = new int[31];

    public int[] Month { get; } = new int[12];

    public int[] DayOfWeek { get; } = new int[7];

    public int[] Year { get; private set; } = [];

    public int[] NearestWeekdays { get; } = new int[31];

    public bool LastDayOfMonth { get; private set; }

    public bool LastWeekday { get; private set; }

    public bool StarDom { get; private set; }

    public bool StarDow { get; private set; }

    public bool StarYear { get; private set; }

    public bool UseAndLogic { get; private set; }

    public bool IsFixedTime { get; private set; }

    public bool AnyNearestWeekday { get; private set; }

    public static CronPattern Parse(string pattern) => new(pattern);

    public int[] Of(CronPart part) =>
        part switch
        {
            CronPart.Second => Second,
            CronPart.Minute => Minute,
            CronPart.Hour => Hour,
            CronPart.Day => Day,
            CronPart.Month => Month,
            CronPart.DayOfWeek => DayOfWeek,
            CronPart.Year => Year,
            _ => NearestWeekdays,
        };

    private void Parse()
    {
        if (_pattern.Contains('@', StringComparison.Ordinal))
            _pattern = JsWhiteSpace.Trim(HandleNicknames(_pattern));
        var e = SplitWhite(_pattern);
        if (e.Count is < 5 or > 7)
            throw Fail($"invalid configuration format ('{_pattern}'), exactly five, six, or seven space separated parts are required.");
        if (e.Count == 5)
            e.Insert(0, "0");
        if (e.Count == 6)
            e.Add("*");
        if (_pattern.Contains('?', StringComparison.Ordinal))
        {
            for (var i = 0; i < e.Count; i++)
                e[i] = e[i].Replace('?', '*');
        }
        if (AsciiUpper(e[3]) == "LW")
        {
            LastWeekday = true;
            e[3] = "";
        }
        else if (AsciiUpper(e[3]).Contains('L', StringComparison.Ordinal))
        {
            var items = e[3].Split(',');
            if (items.Length > 1 && Array.Exists(items, item => AsciiUpper(item) == "LW"))
                throw Fail($"Syntax error, LW can not be in a list in day-of-month ('{e[3]}').");
            if (Array.Exists(items, item => item.Length == 0 || (AsciiUpper(item) != "L" && item.AsSpan().ContainsAny('l', 'L'))))
                throw Fail($"Syntax error, L has to be a value of its own in day-of-month ('{e[3]}').");
            e[3] = string.Join(',', Array.FindAll(items, item => AsciiUpper(item) != "L"));
            LastDayOfMonth = true;
        }
        StarDom = e[3] == "*";
        StarYear = e[6] == "*";
        if (e[4].Length >= 3)
            e[4] = ReplaceAlpha(e[4], MonthNames);
        if (e[5].Length >= 3)
            e[5] = ReplaceAlpha(e[5], DayNames);
        if (e[5].StartsWith('+'))
        {
            UseAndLogic = true;
            e[5] = e[5][1..];
            if (e[5].Length == 0)
                throw Fail("Day-of-week field cannot be empty after '+' modifier.");
        }
        StarDow = e[5] == "*";
        ThrowAtIllegalCharacters(e);
        PartToArray(CronPart.Second, e[0], 0, 1);
        PartToArray(CronPart.Minute, e[1], 0, 1);
        PartToArray(CronPart.Hour, e[2], 0, 1);
        PartToArray(CronPart.Day, e[3], -1, 1);
        PartToArray(CronPart.Month, e[4], -1, 1);
        PartToArray(CronPart.DayOfWeek, e[5], 0, AllWeekdays);
        Year = new int[10_000];
        if (e[6] == "*")
            Array.Fill(Year, 1);
        else
            PartToArray(CronPart.Year, e[6], 0, 1);
        IsFixedTime = IsFixed(e[0], Second) && IsFixed(e[1], Minute) && IsFixed(e[2], Hour);
        AnyNearestWeekday = Array.Exists(NearestWeekdays, value => value != 0);
    }

    private static bool IsFixed(string text, int[] values)
    {
        if (text.Contains('*', StringComparison.Ordinal) || text.Contains('/', StringComparison.Ordinal))
            return false;
        var set = 0;
        foreach (var value in values)
        {
            if (value != 0)
                set++;
        }
        return set == 1;
    }

    private static string HandleNicknames(string pattern)
    {
        var key = JsWhiteSpace.Trim(pattern);
        if (key.Contains('İ', StringComparison.Ordinal))
            return pattern;
        key = key.ToLowerInvariant();
        if (key == "@reboot")
            throw Fail("@reboot is not supported in this environment. This is an event-based trigger that requires system startup detection.");
        foreach (var (name, replacement) in Nicknames)
        {
            if (key == name)
                return replacement;
        }
        return pattern;
    }

    private static List<string> SplitWhite(string text)
    {
        List<string> parts = [];
        var at = 0;
        while (at < text.Length)
        {
            while (at < text.Length && JsWhiteSpace.Is(text[at]))
                at++;
            var start = at;
            while (at < text.Length && !JsWhiteSpace.Is(text[at]))
                at++;
            if (at > start)
                parts.Add(text[start..at]);
        }
        if (parts.Count == 0)
            parts.Add("");
        return parts;
    }

    private static void ThrowAtIllegalCharacters(List<string> parts)
    {
        for (var t = 0; t < parts.Count; t++)
        {
            foreach (var c in parts[t])
            {
                var legal = c is '/' or '*' or ',' or '-' or (>= '0' and <= '9')
                    || (t == 3 && c is 'W' or 'w' or 'L' or 'l')
                    || (t == 5 && c is '#' or 'L' or 'l');
                if (!legal)
                    throw Fail($"configuration entry {t} ({parts[t]}) contains illegal characters.");
            }
        }
    }

    private void PartToArray(CronPart part, string text, int offset, int value)
    {
        if (text.Length == 0 && !(part == CronPart.Day && (LastDayOfMonth || LastWeekday)))
            throw Fail($"configuration entry {Name(part)} ({text}) is empty, check for trailing spaces.");
        if (text == "*")
        {
            Array.Fill(Of(part), value);
            return;
        }
        var items = text.Split(',');
        if (items.Length > 1)
        {
            foreach (var item in items)
                PartToArray(part, item, offset, value);
            return;
        }
        var range = text.Contains('-', StringComparison.Ordinal);
        var step = text.Contains('/', StringComparison.Ordinal);
        if (range && step)
            HandleRangeWithStepping(text, part, offset, value);
        else if (range)
            HandleRange(text, part, offset, value);
        else if (step)
            HandleStepping(text, part, offset, value);
        else if (text.Length > 0)
            HandleNumber(text, part, offset, value);
    }

    private void HandleNumber(string text, CronPart part, int offset, int value)
    {
        var (number, nth) = ExtractNth(text, part);
        var nearest = text.AsSpan().ContainsAny('w', 'W');
        if (part != CronPart.Day && nearest)
            throw Fail("Nearest weekday modifier (W) only allowed in day-of-month.");
        if (nearest)
            part = CronPart.NearestWeekdays;
        var digits = nearest && number.Length > 0 && number[^1] is 'w' or 'W' ? number[..^1] : number;
        var parsed = ToNumber(digits) + offset;
        if (double.IsNaN(parsed))
            throw Fail($"{Name(part)} is not a number: '{text}'");
        SetPart(part, parsed, nth, value);
    }

    private void SetPart(CronPart part, double index, string? nth, int value)
    {
        if (part == CronPart.DayOfWeek)
        {
            if (index == 7)
                index = 0;
            if (index is < 0 or > 6)
                throw Fail($"Invalid value for dayOfWeek: {JsText.NumberText(index)}");
            SetNthWeekdayOfMonth((int)index, nth, value);
            return;
        }
        var limit = part switch
        {
            CronPart.Second or CronPart.Minute => 60,
            CronPart.Hour => 24,
            CronPart.Day or CronPart.NearestWeekdays => 31,
            CronPart.Month => 12,
            _ => 10_000,
        };
        if (part == CronPart.Year && (index < 1 || index >= limit))
            throw Fail($"Invalid value for year: {JsText.NumberText(index)} (supported range: 1-9999)");
        if (index < 0 || index >= limit)
            throw Fail($"Invalid value for {Name(part)}: {JsText.NumberText(index)}");
        Of(part)[(int)index] = value;
    }

    private void SetNthWeekdayOfMonth(int day, string? nth, int value)
    {
        if (nth is null)
        {
            if (value == AllWeekdays)
            {
                DayOfWeek[day] = AllWeekdays;
                return;
            }
            if (value is > 0 and < 6)
            {
                DayOfWeek[day] |= NthBits[value - 1];
                return;
            }
            throw Fail($"nth weekday out of range, should be 1-5 or L. Value: {value}, Type: number");
        }
        if (AsciiUpper(nth) == "L")
        {
            DayOfWeek[day] |= LastWeekdayBit;
            return;
        }
        var number = ToNumber(nth);
        if (number is > 0 and < 6)
        {
            DayOfWeek[day] |= NthBits[(int)number - 1];
            return;
        }
        throw Fail($"nth weekday out of range, should be 1-5 or L. Value: {nth}, Type: string");
    }

    private (string Number, string? Nth) ExtractNth(string text, CronPart part)
    {
        if (text.Contains('#', StringComparison.Ordinal))
        {
            if (part != CronPart.DayOfWeek)
                throw Fail("nth (#) only allowed in day-of-week field");
            var pieces = text.Split('#');
            if (pieces.Length != 2 || pieces[1].Length == 0)
                throw Fail($"Syntax error, illegal nth weekday: '{text}'");
            return (pieces[0], pieces[1]);
        }
        if (text.Length > 0 && text[^1] is 'l' or 'L')
        {
            if (part != CronPart.DayOfWeek)
                throw Fail("L modifier only allowed in day-of-week field (use L alone for day-of-month)");
            return (text[..^1], "L");
        }
        return (text, null);
    }

    private void ValidateRange(double from, double to, double? step, CronPart part, string text)
    {
        if (from > to)
            throw Fail($"From value is larger than to value: '{text}'");
        if (step is not { } value)
            return;
        if (value == 0)
            throw Fail("Syntax error, illegal stepping: 0");
        if (value > Of(part).Length)
            throw Fail($"Syntax error, steps cannot be greater than maximum value of part ({Of(part).Length})");
    }

    private void HandleRangeWithStepping(string text, CronPart part, int offset, int value)
    {
        if (text.AsSpan().ContainsAny('w', 'W'))
            throw Fail("Syntax error, W is not allowed in ranges with stepping.");
        var (body, nth) = ExtractNth(text, part);
        if (!TryRangeWithStep(body, out var low, out var high, out var stride))
            throw Fail($"Syntax error, illegal range with stepping: '{text}'");
        var from = low + offset;
        var to = high + offset;
        ValidateRange(from, to, stride, part, text);
        for (var at = from; at <= to; at += stride)
            SetPart(part, at, nth, value);
    }

    private static bool TryRangeWithStep(string text, out double low, out double high, out double stride)
    {
        low = high = stride = 0;
        var dash = text.IndexOf('-', StringComparison.Ordinal);
        var slash = text.IndexOf('/', StringComparison.Ordinal);
        if (dash <= 0 || slash <= dash + 1 || slash == text.Length - 1)
            return false;
        low = ToNumber(text[..dash]);
        high = ToNumber(text[(dash + 1)..slash]);
        stride = ToNumber(text[(slash + 1)..]);
        return !double.IsNaN(low) && !double.IsNaN(high) && !double.IsNaN(stride);
    }

    private void HandleRange(string text, CronPart part, int offset, int value)
    {
        if (text.AsSpan().ContainsAny('w', 'W'))
            throw Fail("Syntax error, W is not allowed in a range.");
        var (body, nth) = ExtractNth(text, part);
        var bounds = body.Split('-');
        if (bounds.Length != 2)
            throw Fail($"Syntax error, illegal range: '{text}'");
        var from = ToNumber(bounds[0]) + offset;
        var to = ToNumber(bounds[1]) + offset;
        if (double.IsNaN(from))
            throw Fail("Syntax error, illegal lower range (NaN)");
        if (double.IsNaN(to))
            throw Fail("Syntax error, illegal upper range (NaN)");
        ValidateRange(from, to, null, part, text);
        for (var at = from; at <= to; at++)
            SetPart(part, at, nth, value);
    }

    private void HandleStepping(string text, CronPart part, int offset, int value)
    {
        if (text.AsSpan().ContainsAny('w', 'W'))
            throw Fail("Syntax error, W is not allowed in parts with stepping.");
        var (body, nth) = ExtractNth(text, part);
        var pieces = body.Split('/');
        if (pieces.Length != 2)
            throw Fail($"Syntax error, illegal stepping: '{text}'");
        if (pieces[0].Length == 0)
            throw Fail($"Syntax error, stepping with missing prefix ('{text}') is not allowed. Use wildcard (*/step) or range (min-max/step) instead.");
        if (pieces[0] != "*")
            throw Fail($"Syntax error, stepping with numeric prefix ('{text}') is not allowed. Use wildcard (*/step) or range (min-max/step) instead.");
        var stride = ToNumber(pieces[1]);
        if (double.IsNaN(stride))
            throw Fail("Syntax error, illegal stepping: (NaN)");
        var length = Of(part).Length;
        ValidateRange(0, length - 1, stride, part, text);
        for (double at = 0; at < length; at += stride)
        {
            if (part != CronPart.Year || at != 0)
                SetPart(part, at, nth, value);
        }
    }

    private static string ReplaceAlpha(string text, (string Name, string Value)[] names)
    {
        var current = text;
        foreach (var (name, value) in names)
        {
            var source = current;
            var builder = new System.Text.StringBuilder(source.Length);
            var at = 0;
            var last = 0;
            while (at <= source.Length - name.Length)
            {
                if (!source.AsSpan(at, name.Length).Equals(name, StringComparison.OrdinalIgnoreCase) || !IsAsciiMatch(source, at, name))
                {
                    at++;
                    continue;
                }
                var l = at + name.Length - 3;
                var before = l - 1 >= 0 ? source[l - 1] : '\0';
                var after = l + 3 < source.Length ? source[l + 3] : '\0';
                if (IsNameNeighbor(before) || IsNameFollower(after))
                    throw Fail($"Syntax error, a month or day name has to stand alone ('{text}').");
                builder.Append(source, last, at - last).Append(value);
                at += name.Length;
                last = at;
            }
            builder.Append(source, last, source.Length - last);
            current = builder.ToString();
        }
        return current;
    }

    private static bool IsAsciiMatch(string source, int at, string name)
    {
        for (var i = 0; i < name.Length; i++)
        {
            var c = source[at + i];
            if (c >= 0x80)
                return false;
            if ((c is >= 'A' and <= 'Z' ? (char)(c + 32) : c) != name[i])
                return false;
        }
        return true;
    }

    private static bool IsNameNeighbor(char c) => char.IsAsciiLetterOrDigit(c) || c is '/' or '#';

    private static bool IsNameFollower(char c) => char.IsAsciiDigit(c) || (char.IsAsciiLetter(c) && c is not ('l' or 'L'));

    private static double ToNumber(string text)
    {
        if (text.Length == 0)
            return double.NaN;
        foreach (var c in text)
        {
            if (c is < '0' or > '9')
                return double.NaN;
        }
        return double.Parse(text, NumberStyles.None, CultureInfo.InvariantCulture);
    }

    private static string AsciiUpper(string text)
    {
        var chars = text.ToCharArray();
        for (var i = 0; i < chars.Length; i++)
        {
            if (chars[i] is >= 'a' and <= 'z')
                chars[i] = (char)(chars[i] - 32);
        }
        return new string(chars);
    }

    private static string Name(CronPart part) =>
        part switch
        {
            CronPart.Second => "second",
            CronPart.Minute => "minute",
            CronPart.Hour => "hour",
            CronPart.Day => "day",
            CronPart.Month => "month",
            CronPart.DayOfWeek => "dayOfWeek",
            CronPart.Year => "year",
            _ => "nearestWeekdays",
        };

    private static CronException Fail(string reason) => new($"CronPattern: {reason}");
}

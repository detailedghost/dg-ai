using System.Globalization;
using System.Text.RegularExpressions;
using Dg.Core.Cli;
using Dg.Core.Paths;
using Dg.Phone.Receive;
using Dg.Phone.Store;

namespace Dg.Phone.Read;

internal static partial class ReadArgs
{
    private const string ExtEnv = "DG_PHONE_AS";
    private const double MaxSafeInteger = 9_007_199_254_740_991;

    public static string? Text(CliResult.Matched parsed, string name) =>
        parsed.Options.TryGetValue(name, out var option) && option.Value is string text ? text : null;

    public static bool Flag(CliResult.Matched parsed, string name) =>
        parsed.Options.TryGetValue(name, out var option) && option.Value is true;

    public static string? Extension(string? flag, IReadOnlyDictionary<string, string?> env)
    {
        if (flag is not null)
            return Assert(flag, "--as");
        return ProcessEnvironment.Get(env, ExtEnv) is { Length: > 0 } value ? Assert(value, ExtEnv) : null;
    }

    public static string Assert(string value, string source) =>
        HandleRules.IsHandle(value)
            ? value
            : throw new ReadFailure($"{source} must be 1-32 lowercase letters, digits, or dashes, got \"{value}\"");

    public static long? Count(string? text)
    {
        var value = text is null ? 50 : JsNumber.Parse(text);
        if (!double.IsFinite(value) || Math.Floor(value) != value || value <= 0)
            throw new ReadFailure($"-n must be a positive integer, got \"{text}\"");
        return value <= MaxSafeInteger ? (long)value : null;
    }

    public static double Seconds(string? text)
    {
        var value = text is null ? 120 : JsNumber.Parse(text);
        return double.IsFinite(value) && value > 0
            ? value
            : throw new ReadFailure($"--for must be a positive number of seconds, got \"{text}\"");
    }

    private const int MinYear = 1970;
    private const int MaxOffsetMinutes = 14 * 60;

    [GeneratedRegex("^([0-9]{1,9})([smhd])\\z")]
    private static partial Regex Duration();

    [GeneratedRegex("^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:[T ]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\\.([0-9]{1,9}))?)?(Z|([+-])([0-9]{2}):([0-9]{2}))?)?\\z")]
    private static partial Regex IsoTime();

    public static MessageFilter Filter(CliResult.Matched parsed, long now)
    {
        var inbound = Flag(parsed, "in");
        var outbound = Flag(parsed, "out");
        var from = Text(parsed, "from");
        if (inbound && outbound)
            throw new ReadFailure("use --in or --out, not both");
        if (from is not null && outbound)
            throw new ReadFailure("--from picks incoming messages; drop --out");
        var since = Text(parsed, "since");
        return new MessageFilter(
            Direction: inbound || from is not null ? "in" : outbound ? "out" : null,
            Since: since is null ? null : Since(since, now),
            Grep: Text(parsed, "grep")
        );
    }

    public static long Since(string text, long now)
    {
        if (Duration().Match(text) is { Success: true } duration)
        {
            var unit = duration.Groups[2].Value switch
            {
                "s" => 1L,
                "m" => 60L,
                "h" => 3_600L,
                _ => 86_400L,
            };
            return now - long.Parse(duration.Groups[1].Value, CultureInfo.InvariantCulture) * unit;
        }
        var parts = IsoTime().Match(text);
        if (!parts.Success)
            throw SinceFailure(text);
        int Part(int index) => parts.Groups[index].Success ? int.Parse(parts.Groups[index].Value, CultureInfo.InvariantCulture) : 0;
        var (year, month, day, hour, minute, second, offsetMinutes) = (Part(1), Part(2), Part(3), Part(4), Part(5), Part(6), Part(11));
        if (year < MinYear || month is < 1 or > 12 || hour > 23 || minute > 59 || second > 59 || offsetMinutes > 59)
            throw SinceFailure(text);
        if (day < 1 || day > DateTime.DaysInMonth(year, month))
            throw SinceFailure(text);
        var offset = (parts.Groups[9].Value == "-" ? -1 : 1) * (Part(10) * 60 + offsetMinutes);
        if (Math.Abs(offset) > MaxOffsetMinutes)
            throw SinceFailure(text);
        var partial = parts.Groups[7].Value.Any(static c => c != '0') ? 1 : 0;
        return new DateTimeOffset(year, month, day, hour, minute, second, TimeSpan.Zero).ToUnixTimeSeconds() - offset * 60L + partial;
    }

    private static ReadFailure SinceFailure(string text) =>
        new($"--since must be an ISO time like 2026-12-30T09:00Z or a duration like 30m, 2h or 1d, got \"{text}\"");
}

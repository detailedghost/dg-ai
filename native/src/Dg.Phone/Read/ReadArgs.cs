using Dg.Core.Cli;
using Dg.Core.Paths;
using Dg.Phone.Receive;

namespace Dg.Phone.Read;

internal static class ReadArgs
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
}

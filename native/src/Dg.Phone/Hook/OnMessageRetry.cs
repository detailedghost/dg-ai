using System.Globalization;

namespace Dg.Phone.Hook;

public static class OnMessageRetry
{
    public const int MaxAttempts = 5;
    public const double DefaultTimeoutSeconds = 30;
    public const double MaxTimeoutSeconds = int.MaxValue / 1000.0;

    private static readonly long[] DelaysMs = [5_000, 30_000, 120_000, 300_000];

    public static long DelayMs(long attempt) =>
        DelaysMs[(int)Math.Clamp(attempt, 0, DelaysMs.Length - 1)];

    public static bool TryParseTimeoutSeconds(string? value, out double seconds)
    {
        seconds = 0;
        if (string.IsNullOrEmpty(value))
            return false;
        var dot = -1;
        for (var i = 0; i < value.Length; i++)
        {
            if (value[i] == '.' && dot < 0 && i > 0 && i < value.Length - 1)
                dot = i;
            else if (value[i] is < '0' or > '9')
                return false;
        }
        return double.TryParse(value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out seconds)
            && seconds > 0
            && seconds <= MaxTimeoutSeconds;
    }

    public static long TimeoutMs(double seconds) =>
        (long)Math.Floor((seconds * 1000) + 0.5);
}

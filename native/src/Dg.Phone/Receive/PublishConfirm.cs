namespace Dg.Phone.Receive;

public static class PublishConfirm
{
    public const string EnvName = "DG_PHONE_PUBLISH_CONFIRM_MS";
    public const long MinMs = 5_000;
    public const long DefaultMs = 10_000;
    public const long MaxMs = 60_000;

    public static long Resolve(string? envValue, double? setting)
    {
        double parsed;
        if (envValue is not null && !JsNumber.IsBlank(envValue))
            parsed = JsNumber.Parse(envValue);
        else if (setting is { } saved)
            parsed = saved;
        else
            return DefaultMs;
        if (!double.IsFinite(parsed))
            return DefaultMs;
        var rounded = Math.Floor(parsed + 0.5);
        return (long)Math.Min(MaxMs, Math.Max(MinMs, rounded));
    }
}

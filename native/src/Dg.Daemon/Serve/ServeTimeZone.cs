namespace Dg.Daemon.Serve;

/// <summary>Rule K14: the local zone that cron uses, resolved once; null when TZ names a zone this runtime cannot find.</summary>
public static class ServeTimeZone
{
    public static TimeZoneInfo? Resolve(IReadOnlyDictionary<string, string?> env)
    {
        ArgumentNullException.ThrowIfNull(env);
        if (!env.TryGetValue("TZ", out var raw) || string.IsNullOrEmpty(raw))
            return TimeZoneInfo.Local;
        var id = raw[0] == ':' ? raw[1..] : raw;
        try
        {
            return TimeZoneInfo.FindSystemTimeZoneById(id);
        }
        catch (Exception ex) when (ex is TimeZoneNotFoundException or InvalidTimeZoneException or ArgumentException)
        {
            return null;
        }
    }
}

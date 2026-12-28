using System.Text;

namespace Dg.Daemon.Crypto;

/// <summary>
/// Tells a locked Secret Service from a missing key, because <c>secret-tool lookup</c> prints nothing for both.
/// </summary>
internal static class SecretServiceLock
{
    private const string Program = "gdbus";
    private const string ServicePath = "/org/freedesktop/secrets";
    private static readonly TimeSpan CallTimeout = TimeSpan.FromSeconds(2);

    public static bool IsLocked(IReadOnlyDictionary<string, string?> env)
    {
        try
        {
            return DefaultCollection(Call(env, ServicePath, "org.freedesktop.Secret.Service.ReadAlias", "default")) is { } collection
                && Call(env, collection, "org.freedesktop.DBus.Properties.Get", "org.freedesktop.Secret.Collection", "Locked")
                    .Contains("true", StringComparison.Ordinal);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return false;
        }
    }

    private static string? DefaultCollection(string reply)
    {
        var start = reply.IndexOf("'/org/", StringComparison.Ordinal) + 1;
        var end = start == 0 ? -1 : reply.IndexOf('\'', start);
        return end < 0 ? null : reply[start..end];
    }

    private static string Call(IReadOnlyDictionary<string, string?> env, string path, string method, params string[] arguments)
    {
        var result = KeychainTool.Run(
            Program,
            ["call", "--session", "--dest", "org.freedesktop.secrets", "--object-path", path, "--method", method, .. arguments],
            env,
            CallTimeout
        );
        return result is { TimedOut: false, Drained: true, Status: 0 } ? Encoding.UTF8.GetString(result.Stdout.Span) : "";
    }
}

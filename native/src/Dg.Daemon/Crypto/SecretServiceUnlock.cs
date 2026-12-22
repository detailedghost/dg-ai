using System.Text;

namespace Dg.Daemon.Crypto;

/// <summary>
/// Asks the session Secret Service to unlock before a lookup gives up.
/// A prompt is shown only when a display exists, and every call is bounded so a
/// headless session or a missing prompt handler cannot hang the daemon.
/// </summary>
internal static class SecretServiceUnlock
{
    private static readonly TimeSpan CallTimeout = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan PromptTimeout = TimeSpan.FromSeconds(8);
    private const string Bus = "org.freedesktop.secrets";
    private const string ServicePath = "/org/freedesktop/secrets";

    public static void TryUnlock(IReadOnlyDictionary<string, string?> env)
    {
        ArgumentNullException.ThrowIfNull(env);
        if (!OperatingSystem.IsLinux())
            return;
        try
        {
            TryUnlockCore(env);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
        }
    }

    private static void TryUnlockCore(IReadOnlyDictionary<string, string?> env)
    {
        var gdbus = Find(env, "gdbus");
        if (gdbus is null)
            return;
        if (!NameOwned(gdbus, env))
        {
            // A call activates a service that is installed but not running, such as kwalletd.
            Call(gdbus, env, ["call", "--session", "--dest", Bus, "--object-path", ServicePath, "--method", "org.freedesktop.DBus.Peer.Ping"], CallTimeout);
            if (!NameOwned(gdbus, env))
                return;
        }
        var alias = Call(gdbus, env, ["call", "--session", "--dest", Bus, "--object-path", ServicePath, "--method", "org.freedesktop.Secret.Service.ReadAlias", "default"], CallTimeout);
        var collection = ObjectPath(alias);
        if (collection is null || collection == "/")
            return;
        var locked = Call(gdbus, env, ["call", "--session", "--dest", Bus, "--object-path", collection, "--method", "org.freedesktop.DBus.Properties.Get", "org.freedesktop.Secret.Collection", "Locked"], CallTimeout);
        if (locked is null || !locked.Contains("true", StringComparison.Ordinal))
            return;
        var unlocked = Call(
            gdbus,
            env,
            ["call", "--session", "--dest", Bus, "--object-path", ServicePath, "--method", "org.freedesktop.Secret.Service.Unlock", $"['{collection}']"],
            CallTimeout
        );
        var prompt = LastObjectPath(unlocked);
        if (prompt is null || prompt == "/")
            return;
        if (!HasDisplay(env))
        {
            Call(gdbus, env, ["call", "--session", "--dest", Bus, "--object-path", prompt, "--method", "org.freedesktop.Secret.Prompt.Dismiss"], CallTimeout);
            return;
        }
        var answered = Call(gdbus, env, ["call", "--session", "--dest", Bus, "--object-path", prompt, "--method", "org.freedesktop.Secret.Prompt.Prompt", ""], PromptTimeout);
        if (answered is null)
            Call(gdbus, env, ["call", "--session", "--dest", Bus, "--object-path", prompt, "--method", "org.freedesktop.Secret.Prompt.Dismiss"], CallTimeout);
    }

    private static bool NameOwned(string gdbus, IReadOnlyDictionary<string, string?> env)
    {
        var reply = Call(gdbus, env, ["call", "--session", "--dest", "org.freedesktop.DBus", "--object-path", "/org/freedesktop/DBus", "--method", "org.freedesktop.DBus.NameHasOwner", Bus], CallTimeout);
        return reply is not null && reply.Contains("true", StringComparison.Ordinal);
    }

    private static bool HasDisplay(IReadOnlyDictionary<string, string?> env) =>
        Present(env, "DISPLAY") || Present(env, "WAYLAND_DISPLAY");

    private static bool Present(IReadOnlyDictionary<string, string?> env, string name) =>
        env.TryGetValue(name, out var value) && !string.IsNullOrWhiteSpace(value);

    private static string? Call(string program, IReadOnlyDictionary<string, string?> env, IReadOnlyList<string> arguments, TimeSpan timeout)
    {
        var result = KeychainTool.Run(program, arguments, env, timeout);
        if (result.TimedOut || !result.Drained || result.Status != 0)
            return null;
        return Encoding.UTF8.GetString(result.Stdout.Span);
    }

    private static string? ObjectPath(string? reply)
    {
        if (reply is null)
            return null;
        var start = reply.IndexOf("'/org/", StringComparison.Ordinal);
        if (start < 0)
            return null;
        var end = reply.IndexOf('\'', start + 1);
        return end < 0 ? null : reply[(start + 1)..end];
    }

    private static string? LastObjectPath(string? reply)
    {
        if (reply is null)
            return null;
        string? found = null;
        var index = 0;
        while (true)
        {
            var start = reply.IndexOf("/org/", index, StringComparison.Ordinal);
            if (start < 0)
                return found;
            var end = start;
            while (end < reply.Length && reply[end] is not ('\'' or ')' or ',' or ' ' or ']'))
                end++;
            found = reply[start..end];
            index = end;
        }
    }

    private static string? Find(IReadOnlyDictionary<string, string?> env, string name)
    {
        var path = env.TryGetValue("PATH", out var configured) && !string.IsNullOrEmpty(configured)
            ? configured
            : Environment.GetEnvironmentVariable("PATH");
        if (string.IsNullOrEmpty(path))
            return null;
        foreach (var directory in path.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            var candidate = Path.Combine(directory, name);
            if (File.Exists(candidate))
                return candidate;
        }
        return null;
    }
}

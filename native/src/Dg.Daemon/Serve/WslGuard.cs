using System.Text;
using Dg.Core.Paths;
using Dg.Core.Process;
using Dg.Daemon.Errors;

namespace Dg.Daemon.Serve;

public static class WslGuard
{
    public const string NotWsl = "n/a";

    private const string Remediation =
        "loopback is only reachable from a Windows-side browser when WSL uses mirrored networking. "
        + "Set networkingMode=mirrored under [wsl2] in %UserProfile%\\.wslconfig on the Windows side, then run `wsl --shutdown` and restart.";
    private const string Marker = "networkingmode";
    private static readonly string[] Modes = ["mirrored", "nat", "unknown"];
    private static readonly TimeSpan CaptureTimeout = TimeSpan.FromSeconds(10);

    public static string Check(IReadOnlyDictionary<string, string?> env, Func<bool>? isWsl = null)
    {
        ArgumentNullException.ThrowIfNull(env);
        if (!(isWsl?.Invoke() ?? DetectWsl(env)))
            return NotWsl;
        var mode = Resolve(env);
        return mode == "nat"
            ? throw new DaemonCliException(
                $"dg daemon refuses to start on WSL in NAT networking mode: {Remediation}",
                DaemonExitCodes.WslNatNetworking
            )
            : mode;
    }

    private static bool DetectWsl(IReadOnlyDictionary<string, string?> env)
    {
        if (env.TryGetValue("WSL_DISTRO_NAME", out var distro) && !string.IsNullOrEmpty(distro))
            return true;
        if (!OperatingSystem.IsLinux())
            return false;
        try
        {
            return File.ReadAllText("/proc/version").Contains("microsoft", StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    private static string Resolve(IReadOnlyDictionary<string, string?> env)
    {
        if (env.TryGetValue("DG_WSL_NETWORKING_MODE", out var raw) && !string.IsNullOrEmpty(raw))
        {
            var mode = raw.Trim().ToLowerInvariant();
            return Array.IndexOf(Modes, mode) >= 0
                ? mode
                : throw new DaemonCliException(
                    $"DG_WSL_NETWORKING_MODE must be one of {string.Join(", ", Modes)}, got \"{raw}\"",
                    DaemonExitCodes.WslNatNetworking
                );
        }
        return Detect(env);
    }

    private static string Detect(IReadOnlyDictionary<string, string?> env)
    {
        try
        {
            var profile = Run(env, "cmd.exe", "/c", "echo", "%USERPROFILE%");
            if (profile is null)
                return "unknown";
            var winPath = $"{StripOneNewline(profile)}\\.wslconfig";
            var linuxPath = Run(env, "wslpath", "-u", winPath)?.Trim();
            if (linuxPath is null)
                return "unknown";
            var contents = TryRead(linuxPath);
            return contents is null ? "nat" : FindMode(contents) is { } found ? found : "nat";
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return "unknown";
        }
    }

    private static string? Run(IReadOnlyDictionary<string, string?> env, string program, params string[] args)
    {
        var path = ExecutableLookup.Which(program, env);
        if (path is null)
            throw new FileNotFoundException(program);
        var result = ProcessLauncher.Capture(new ProcessStart(path, args), CaptureTimeout);
        return result is { Status: 0, TimedOut: false, Drained: true } ? Encoding.UTF8.GetString(result.Stdout.Span) : null;
    }

    private static string StripOneNewline(string text) =>
        text.EndsWith("\r\n", StringComparison.Ordinal) ? text[..^2]
        : text.EndsWith('\n') ? text[..^1]
        : text;

    private static string? TryRead(string path)
    {
        try
        {
            return File.ReadAllText(path);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static string? FindMode(string contents)
    {
        var from = 0;
        while (contents.IndexOf(Marker, from, StringComparison.OrdinalIgnoreCase) is var at and >= 0)
        {
            var i = at + Marker.Length;
            while (i < contents.Length && char.IsWhiteSpace(contents[i]))
                i++;
            if (i < contents.Length && contents[i] == '=')
            {
                i++;
                while (i < contents.Length && char.IsWhiteSpace(contents[i]))
                    i++;
                var start = i;
                while (i < contents.Length && (char.IsAsciiLetterOrDigit(contents[i]) || contents[i] == '_'))
                    i++;
                if (i > start)
                    return contents[start..i].ToLowerInvariant() == "mirrored" ? "mirrored" : "nat";
            }
            from = at + 1;
        }
        return null;
    }
}

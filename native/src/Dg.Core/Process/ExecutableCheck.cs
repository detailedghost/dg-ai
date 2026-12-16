using Dg.Core.Paths;

namespace Dg.Core.Process;

/// <summary>Where argv[0] resolves on PATH and the real file behind it; null members when it does not resolve.</summary>
public readonly record struct ExecutableLookupResult(string? ResolvedPath, string? RealPath);

public static class ExecutableCheck
{
    private static readonly HashSet<string> Forbidden = new(StringComparer.Ordinal)
    {
        "sh",
        "bash",
        "dash",
        "zsh",
        "ksh",
        "csh",
        "tcsh",
        "fish",
        "cmd",
        "cmd.exe",
        "powershell",
        "powershell.exe",
        "pwsh",
        "pwsh.exe",
        "env",
        "osascript",
        "node",
        "bun",
        "python",
        "python3",
        "perl",
        "ruby",
        "php",
        "lua",
        "luajit",
        "deno",
        "tclsh",
        "wish",
        "expect",
        "awk",
        "gawk",
        "busybox",
        "xargs",
        "find",
        "nohup",
        "setsid",
        "script",
        "ssh",
        "nc",
        "ncat",
        "socat",
    };

    public static ExecutableLookupResult Lookup(string? executable, string? path)
    {
        if (string.IsNullOrEmpty(executable))
            return default;
        var resolved = ExecutableLookup.Which(executable, new Dictionary<string, string?> { ["PATH"] = path });
        return resolved is null ? default : new ExecutableLookupResult(resolved, RealPath.Resolve(resolved));
    }

    public static bool IsForbidden(string basename) => Forbidden.Contains(Normalize(basename));

    public static string? Verdict(string? executable, ExecutableLookupResult lookup)
    {
        if (string.IsNullOrEmpty(executable))
            return "has no executable in argv[0]";
        if (lookup.ResolvedPath is not { } resolved)
            return $"executable \"{executable}\" does not resolve on PATH";
        var linkName = Path.GetFileName(resolved);
        var realName = lookup.RealPath is { } real ? Path.GetFileName(real) : linkName;
        if (IsForbidden(linkName))
            return Refusal(executable, linkName);
        return IsForbidden(realName) ? Refusal(executable, realName) : null;
    }

    private static string Refusal(string executable, string forbidden) =>
        $"resolves \"{executable}\" to forbidden shell or script host \"{forbidden}\"";

    private static string Normalize(string name)
    {
        var lower = name.ToLowerInvariant();
        var end = lower.Length;
        while (true)
        {
            var digits = end;
            while (digits > 0 && char.IsAsciiDigit(lower[digits - 1]))
                digits--;
            if (digits == end || digits == 0 || lower[digits - 1] != '.')
                break;
            end = digits - 1;
        }
        var trimmed = end;
        while (trimmed > 0 && char.IsAsciiDigit(lower[trimmed - 1]))
            trimmed--;
        return lower[..trimmed];
    }
}

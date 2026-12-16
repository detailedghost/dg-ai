using Dg.Core.Daemon;
using Dg.Core.Files;
using Dg.Core.Json;
using Dg.Daemon.Autostart;

namespace Dg.Daemon.Commands;

/// <summary>Port of the unit file lookups of autostart.ts.</summary>
internal static class LoginUnit
{
    public const string Name = "dg-daemon";

    private static readonly string[] XdgKeys = ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"];

    public static (AutostartKind Kind, string Path)? Location(LifecycleHost host) =>
        host.Platform switch
        {
            "linux" => (AutostartKind.Systemd, Path.Combine(host.EnvValue("XDG_CONFIG_HOME") ?? Path.Combine(host.HomeDir, ".config"), "systemd", "user", AutostartCommands.SystemdUnitName(Name))),
            "darwin" => (AutostartKind.Launchd, Path.Combine(host.HomeDir, "Library", "LaunchAgents", $"{AutostartCommands.LaunchdLabel(Name)}.plist")),
            "win32" => (AutostartKind.Task, Path.Combine(host.Paths.DaemonDir, $"{Name}.task.xml")),
            _ => null,
        };

    public static string WslTaskXmlPath(LifecycleHost host) => Path.Combine(host.Paths.DaemonDir, "dg-daemon-wsl.task.xml");

    public static Dictionary<string, string> Xdg(LifecycleHost host)
    {
        var set = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var key in XdgKeys)
        {
            if (host.EnvValue(key) is { } value)
                set[key] = value;
        }
        return set;
    }

    public static AutostartKind? Installed(LifecycleHost host) => Location(host) is { } location && File.Exists(location.Path) ? location.Kind : null;

    public static byte[] Payload(AutostartKind kind, AutostartSpec spec, IReadOnlyDictionary<string, string> xdg) =>
        kind switch
        {
            AutostartKind.Systemd => System.Text.Encoding.UTF8.GetBytes(AutostartUnits.SystemdText(spec, xdg)),
            AutostartKind.Launchd => System.Text.Encoding.UTF8.GetBytes(AutostartUnits.LaunchdText(spec)),
            _ => AutostartUnits.WindowsTaskXmlBytes(spec),
        };

    public static AutostartKind? Current(LifecycleHost host, AutostartSpec spec)
    {
        if (Location(host) is not { } location || !File.Exists(location.Path))
            return null;
        try
        {
            return PrivateFile.ReadAllBytes(location.Path).AsSpan().SequenceEqual(Payload(location.Kind, spec, Xdg(host))) ? location.Kind : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    public static AutostartKind? Manages(LifecycleHost host)
    {
        if (Location(host) is not { } location || !File.Exists(location.Path))
            return null;
        var recorded = new Dictionary<string, string>(StringComparer.Ordinal);
        if (location.Kind != AutostartKind.Task)
        {
            string text;
            try
            {
                text = PrivateFile.ReadAllText(location.Path);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                return null;
            }
            if (location.Kind == AutostartKind.Systemd)
                SystemdRecorded(text, recorded);
            else
                LaunchdRecorded(text, recorded);
        }
        if (Absolute(recorded.GetValueOrDefault("DG_HOME")) != Absolute(host.EnvValue("DG_HOME")))
            return null;
        if (location.Kind == AutostartKind.Systemd)
        {
            foreach (var key in XdgKeys)
            {
                if (NullIfEmpty(recorded.GetValueOrDefault(key)) != host.EnvValue(key))
                    return null;
            }
        }
        return location.Kind;
    }

    public static void WriteFile(string path, ReadOnlySpan<byte> data)
    {
        PrivateFile.EnsureDirectory(Path.GetDirectoryName(path)!);
        PrivateFile.WriteAtomic(path, data);
    }

    public static async Task<bool> DaemonIsLiveAsync(LifecycleHost host, CancellationToken ct) =>
        PidFile.Read(host.Paths.PidPath) is { } handle && await DaemonLiveness.IsLiveAsync(handle, LoopbackHttp.Shared, ct).ConfigureAwait(false);

    public static string FirstLine(string text)
    {
        var end = text.IndexOf('\n', StringComparison.Ordinal);
        return JsWhiteSpace.Trim(end < 0 ? text : text[..end]);
    }

    private static string? NullIfEmpty(string? value) => string.IsNullOrEmpty(value) ? null : value;

    private static string? Absolute(string? value) =>
        string.IsNullOrEmpty(value) ? null : Path.TrimEndingDirectorySeparator(Path.GetFullPath(value));

    private static void SystemdRecorded(string text, Dictionary<string, string> recorded)
    {
        const string Prefix = "Environment=\"";
        foreach (var line in text.Split('\n'))
        {
            if (!line.StartsWith(Prefix, StringComparison.Ordinal) || !line.EndsWith('"') || line.Length < Prefix.Length + 3)
                continue;
            var nameEnd = Prefix.Length;
            while (nameEnd < line.Length && (char.IsAsciiLetterUpper(line[nameEnd]) || line[nameEnd] == '_'))
                nameEnd++;
            if (nameEnd == Prefix.Length || nameEnd >= line.Length - 1 || line[nameEnd] != '=')
                continue;
            recorded[line[Prefix.Length..nameEnd]] = UnescapeEnvironment(line[(nameEnd + 1)..^1]);
        }
    }

    private static string UnescapeEnvironment(string value)
    {
        var result = new System.Text.StringBuilder(value.Length);
        for (var i = 0; i < value.Length; i++)
        {
            if (value[i] == '\\' && i + 1 < value.Length && value[i + 1] is '\\' or '"')
                result.Append(value[++i]);
            else if (value[i] == '%' && i + 1 < value.Length && value[i + 1] == '%')
            {
                result.Append('%');
                i++;
            }
            else
                result.Append(value[i]);
        }
        return result.ToString();
    }

    private static void LaunchdRecorded(string text, Dictionary<string, string> recorded)
    {
        const string Key = "<key>DG_HOME</key>";
        for (var at = text.IndexOf(Key, StringComparison.Ordinal); at >= 0; at = text.IndexOf(Key, at + 1, StringComparison.Ordinal))
        {
            var i = at + Key.Length;
            while (i < text.Length && char.IsWhiteSpace(text[i]))
                i++;
            if (!text.AsSpan(i).StartsWith("<string>", StringComparison.Ordinal))
                continue;
            var start = i + "<string>".Length;
            var end = text.IndexOf('<', start);
            if (end < 0 || !text.AsSpan(end).StartsWith("</string>", StringComparison.Ordinal))
                continue;
            recorded["DG_HOME"] = text[start..end]
                .Replace("&lt;", "<", StringComparison.Ordinal)
                .Replace("&gt;", ">", StringComparison.Ordinal)
                .Replace("&amp;", "&", StringComparison.Ordinal);
        }
    }
}

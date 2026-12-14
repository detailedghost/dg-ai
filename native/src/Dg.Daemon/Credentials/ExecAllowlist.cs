using System.Security.Cryptography;
using System.Text;
using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Core.Process;

namespace Dg.Daemon.Credentials;

public sealed record ExecAllowEntry(string Path, string? Sha256, string? Glob, bool AllowAnyArgs);

public sealed record ExecAllowRequest(string File, string Command, string Cwd, IReadOnlyList<string> Names)
{
    public string? DaemonPath { get; init; }
}

public abstract record AExecAllowVerdict;

public sealed record Allowed(string Path, byte[] Bytes) : AExecAllowVerdict
{
    protected override bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Path = ").Append(Path).Append(", Bytes = ").Append(Bytes.Length);
        return true;
    }
}

public sealed record Refused(string Error) : AExecAllowVerdict;

public static class ExecAllowlist
{
    public const string AllowAnyArgs = "allow-any-args";

    private const string PinPrefix = "sha256=";
    private const char LineSeparator = (char)0x2028;
    private const char ParagraphSeparator = (char)0x2029;

    private static readonly HashSet<string> GeneralTools = new(StringComparer.Ordinal)
    {
        "sh", "bash", "zsh", "fish", "dash", "ksh", "mksh", "csh", "tcsh", "ash", "busybox", "toybox", "env", "node", "nodejs", "bun",
        "bunx", "deno", "npx", "npm", "pnpm", "yarn", "osascript", "pwsh", "powershell", "cmd", "xargs", "parallel", "nohup", "timeout",
        "nice", "ionice", "setsid", "stdbuf", "sudo", "doas", "su", "runuser", "chroot", "unshare", "script", "watch", "find", "awk",
        "gawk", "mawk", "nawk", "sed", "expect", "ssh", "scp", "sftp", "rsync", "time", "curl", "wget", "httpie", "http", "https", "nc",
        "ncat", "netcat", "socat", "telnet", "ftp", "git", "hg", "svn", "tar", "zip", "unzip", "make", "cmake", "docker", "podman",
        "kubectl", "vi", "vim", "nvim", "emacs", "nano", "less", "more", "man", "tee", "dd", "cp", "mv", "install", "openssl", "gpg",
        "jq", "aws", "gcloud", "az", "gh", "glab",
    };

    private static readonly HashSet<string> ScriptRunners = new(StringComparer.Ordinal)
    {
        "sh", "bash", "zsh", "fish", "dash", "ksh", "mksh", "csh", "tcsh", "ash", "node", "nodejs", "bun", "deno", "pwsh", "osascript",
    };

    private static readonly string[] VersionedTools = ["python", "pypy", "perl", "ruby", "php", "lua", "tclsh"];

    public static IReadOnlyList<ExecAllowEntry> Parse(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        var entries = new List<ExecAllowEntry>();
        foreach (var raw in text.Split('\n'))
        {
            var line = raw.EndsWith('\r') ? raw[..^1] : raw;
            if (SplitLine(line) is not { } split || split.Path.Length == 0 || !IsAbsolute(split.Path))
                continue;
            string? pin = null;
            string? glob = null;
            var anyArgs = false;
            foreach (var field in split.Fields)
            {
                var isPin = field.StartsWith(PinPrefix, StringComparison.Ordinal);
                if (isPin)
                    pin ??= field[PinPrefix.Length..].ToLowerInvariant();
                if (field == AllowAnyArgs)
                    anyArgs = true;
                else if (!isPin)
                    glob ??= field;
            }
            entries.Add(new ExecAllowEntry(split.Path, pin, glob, anyArgs));
        }
        return entries;
    }

    public static bool GlobMatches(string glob, string name)
    {
        ArgumentNullException.ThrowIfNull(glob);
        ArgumentNullException.ThrowIfNull(name);
        return Match(glob, 0, name, 0);
    }

    public static bool IsGeneralTool(string path)
    {
        ArgumentNullException.ThrowIfNull(path);
        var name = AsciiLower(BaseName(path));
        if (name.EndsWith(".exe", StringComparison.Ordinal))
            name = name[..^4];
        return GeneralTools.Contains(name) || IsVersioned(name);
    }

    public static string? ShebangInterpreter(ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length < 2 || bytes[0] != (byte)'#' || bytes[1] != (byte)'!')
            return null;
        var rest = bytes[2..];
        var end = rest.IndexOf((byte)'\n');
        var line = end == -1 ? rest[..Math.Min(rest.Length, 254)] : rest[..end];
        var words = Words(JsWhiteSpace.Trim(Encoding.UTF8.GetString(line)));
        if (BaseName(words.Length == 0 ? "" : words[0]) != "env")
            return words.Length == 0 ? "" : words[0];
        for (var i = 1; i < words.Length; i++)
        {
            if (!words[i].StartsWith('-') && !words[i].Contains('=', StringComparison.Ordinal))
                return words[i];
        }
        return null;
    }

    public static AExecAllowVerdict Check(ExecAllowRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        var file = request.File;
        if (!RegularFile.TryReadAll(file, out var listed))
            return new Refused(
                $"credentials exec runs commands with pw/ values only when {file} lists them. The file does not exist. The person makes a small fixed wrapper script that the agent cannot write, then runs dg credentials allow <script> [glob] and adds the line it prints."
            );
        if (Resolve(request.Command, request.Cwd, request.DaemonPath ?? Environment.GetEnvironmentVariable("PATH") ?? "") is not { } resolved)
            return new Refused($"credentials exec could not find {request.Command} as an executable file.");
        var entries = new List<ExecAllowEntry>();
        foreach (var entry in Parse(new UTF8Encoding(false).GetString(listed)))
        {
            if (RealPath.Resolve(entry.Path) == resolved)
                entries.Add(entry);
        }
        var names = request.Names;
        foreach (var name in names)
        {
            if (Covering(entries, name).Count == 0)
                return new Refused($"{resolved} is not listed in {file} for {string.Join(", ", names)}. The person adds it there to allow it.");
        }
        if (!RegularFile.TryReadAll(resolved, out var bytes))
            return new Refused($"credentials exec could not read {resolved}.");
        var hash = Convert.ToHexStringLower(SHA256.HashData(bytes));
        foreach (var name in names)
        {
            if (Pinned(entries, name, hash).Count == 0)
                return new Refused(
                    AnyUnpinned(entries, names)
                        ? $"{file} lists {resolved} without a sha256 pin. Run dg credentials allow {resolved} and use the line it prints."
                        : $"The sha256 of {resolved} changed since {file} pinned it, so credentials exec refuses it. The person checks the file, then pins it again with dg credentials allow."
                );
        }
        if (NeedsAnyArgs(request.Command, resolved, bytes))
        {
            foreach (var name in names)
            {
                if (!Pinned(entries, name, hash).Exists(entry => entry.AllowAnyArgs))
                    return new Refused(
                        $"{resolved} is a shell, interpreter or general tool whose arguments can run code or send data anywhere, so credentials exec refuses it with pw/ values even though {file} lists it. Only a line with {AllowAnyArgs} allows it; prefer a small fixed wrapper script."
                    );
            }
        }
        return new Allowed(resolved, bytes);
    }

    private static List<ExecAllowEntry> Covering(List<ExecAllowEntry> entries, string name) =>
        entries.FindAll(entry => entry.Glob is null || GlobMatches(entry.Glob, name));

    private static List<ExecAllowEntry> Pinned(List<ExecAllowEntry> entries, string name, string hash) =>
        Covering(entries, name).FindAll(entry => entry.Sha256 == hash);

    private static bool AnyUnpinned(List<ExecAllowEntry> entries, IReadOnlyList<string> names)
    {
        foreach (var name in names)
        {
            if (Covering(entries, name).TrueForAll(entry => entry.Sha256 is null))
                return true;
        }
        return false;
    }

    private static bool NeedsAnyArgs(string command, string resolved, byte[] bytes)
    {
        if (IsGeneralTool(command) || IsGeneralTool(resolved))
            return true;
        return ShebangInterpreter(bytes) is { } interpreter && IsGeneralTool(interpreter) && !IsScriptRunner(BaseName(interpreter));
    }

    private static bool IsScriptRunner(string name)
    {
        var lower = AsciiLower(name);
        return ScriptRunners.Contains(lower) || IsVersioned(lower);
    }

    private static bool IsVersioned(string lower)
    {
        foreach (var stem in VersionedTools)
        {
            if (!lower.StartsWith(stem, StringComparison.Ordinal))
                continue;
            var tail = lower.AsSpan(stem.Length);
            var digitsOrDots = true;
            foreach (var c in tail)
                digitsOrDots &= c is (>= '0' and <= '9') or '.';
            if (digitsOrDots)
                return true;
        }
        return false;
    }

    private static string? Resolve(string command, string cwd, string daemonPath)
    {
        string? real;
        if (command.Contains('/', StringComparison.Ordinal) || command.Contains('\\', StringComparison.Ordinal))
            real = RealPath.Resolve(Path.GetFullPath(command, Path.GetFullPath(cwd)));
        else
            real = ExecutableCheck.Lookup(command, daemonPath).RealPath;
        return real is not null && RegularFile.Is(real) ? real : null;
    }

    private static bool Match(string glob, int g, string name, int n)
    {
        while (g < glob.Length)
        {
            if (glob[g] == '*')
            {
                for (var k = n; ; k++)
                {
                    if (Match(glob, g + 1, name, k))
                        return true;
                    if (k == name.Length || name[k] == '/')
                        return false;
                }
            }
            if (n == name.Length || glob[g] != name[n])
                return false;
            g++;
            n++;
        }
        return n == name.Length;
    }

    private static (string Path, List<string> Fields)? SplitLine(string line)
    {
        var start = 0;
        while (start < line.Length && JsWhiteSpace.Is(line[start]))
            start++;
        var trimmed = line[start..];
        if (!trimmed.StartsWith('"'))
        {
            var fields = Fields(trimmed);
            return fields.Count == 0 ? null : (fields[0], fields[1..]);
        }
        var path = new StringBuilder();
        var i = 1;
        while (i < trimmed.Length && trimmed[i] != '"')
        {
            if (trimmed[i] == '\\')
            {
                if (i + 1 >= trimmed.Length || IsLineTerminator(trimmed[i + 1]))
                    return null;
                path.Append(trimmed[i + 1]);
                i += 2;
                continue;
            }
            path.Append(trimmed[i]);
            i++;
        }
        if (i >= trimmed.Length || (i + 1 < trimmed.Length && !JsWhiteSpace.Is(trimmed[i + 1])))
            return null;
        return (path.ToString(), Fields(trimmed[(i + 1)..]));
    }

    private static List<string> Fields(string text)
    {
        var cut = CommentStart(text);
        return [.. Words(JsWhiteSpace.Trim(cut < 0 ? text : text[..cut]))];
    }

    private static int CommentStart(string text)
    {
        var lastTerminator = -1;
        for (var i = 0; i < text.Length; i++)
        {
            if (IsLineTerminator(text[i]))
                lastTerminator = i;
        }
        for (var i = lastTerminator + 1; i < text.Length; i++)
        {
            if (text[i] == '#')
                return i;
        }
        return -1;
    }

    private static string[] Words(string text)
    {
        var words = new List<string>();
        var i = 0;
        while (i < text.Length)
        {
            while (i < text.Length && JsWhiteSpace.Is(text[i]))
                i++;
            var start = i;
            while (i < text.Length && !JsWhiteSpace.Is(text[i]))
                i++;
            if (i > start)
                words.Add(text[start..i]);
        }
        return [.. words];
    }

    private static bool IsLineTerminator(char c) => c is '\n' or '\r' or LineSeparator or ParagraphSeparator;

    private static bool IsAbsolute(string path) =>
        OperatingSystem.IsWindows()
            ? path.StartsWith('/') || path.StartsWith('\\') || (path.Length >= 3 && char.IsAsciiLetter(path[0]) && path[1] == ':' && path[2] is '/' or '\\')
            : path.StartsWith('/');

    private static string BaseName(string path)
    {
        var end = path.Length;
        while (end > 1 && IsSeparator(path[end - 1]))
            end--;
        var start = end;
        while (start > 0 && !IsSeparator(path[start - 1]))
            start--;
        return path[start..end];
    }

    private static bool IsSeparator(char c) => c == '/' || (OperatingSystem.IsWindows() && c == '\\');

    private static string AsciiLower(string text)
    {
        var chars = text.ToCharArray();
        for (var i = 0; i < chars.Length; i++)
        {
            if (chars[i] is >= 'A' and <= 'Z')
                chars[i] = (char)(chars[i] + 32);
        }
        return new string(chars);
    }
}

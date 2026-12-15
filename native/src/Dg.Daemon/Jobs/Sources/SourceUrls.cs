using System.Text;
using Dg.Core.Daemon;
using Dg.Daemon.Errors;

namespace Dg.Daemon.Jobs;

public enum SourceKind
{
    Git,
    Path,
}

/// <summary>A git argument split into its URL and its ref; ToString prints the URL with no user part.</summary>
public sealed record GitArgument(string Url, string? Ref)
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Url = ").Append(SourceUrls.DisplayUrl(Url)).Append(", Ref = ").Append(Ref);
        return true;
    }
}

/// <summary>The hand scanners of job-source.ts: classifySource, splitGitArgument, displayUrl, refuseCredentialsInUrl and sourceNameOf.</summary>
public static class SourceUrls
{
    public const string Prefix = "job add:";

    public static DaemonCliException Stop(string message, string prefix = Prefix) => new(Sanitize.Apply($"{prefix} {message}"));

    public static SourceKind Classify(string argument)
    {
        ArgumentNullException.ThrowIfNull(argument);
        if (argument.StartsWith('-'))
            throw Stop("a URL or a ref cannot start with \"-\"");
        if (HelperLength(argument) is > 0 and var helper)
            throw Stop($"the URL scheme \"{argument[..helper].ToLowerInvariant()}::\" is not allowed");
        if (SchemeLength(argument) > 0 || IsScp(argument))
            return SourceKind.Git;
        if (argument.StartsWith("./", StringComparison.Ordinal) || argument.StartsWith("../", StringComparison.Ordinal) || argument.StartsWith('/') || argument.StartsWith('~') || IsDrive(argument))
            return SourceKind.Path;
        throw Stop($"\"{argument}\" is not a path or a URL — for a local file write ./{argument}; for a command put it after a bare --");
    }

    public static GitArgument Split(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        var scheme = SchemeLength(value);
        var body = value[scheme..];
        var at = body.LastIndexOf('@');
        if (at > 0 && body.AsSpan(0, at).IndexOfAny('/', ':') >= 0)
            return new GitArgument(value[..(scheme + at)], body[(at + 1)..]);
        return new GitArgument(value, null);
    }

    public static string DisplayUrl(string url)
    {
        ArgumentNullException.ThrowIfNull(url);
        var scheme = SchemeLength(url);
        if (scheme > 0)
        {
            var rest = url[scheme..];
            var end = rest.IndexOf('/', StringComparison.Ordinal) is var slash and >= 0 ? slash : rest.Length;
            var authority = rest[..end];
            return string.Concat(url.AsSpan(0, scheme), authority.AsSpan(authority.LastIndexOf('@') + 1), rest.AsSpan(end));
        }
        return IsScp(url) ? url[(url.IndexOf('@', StringComparison.Ordinal) + 1)..] : url;
    }

    public static void RefuseCredentials(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        string? user = null;
        var scheme = SchemeLength(value);
        if (scheme > 0)
        {
            var rest = value[scheme..];
            var slash = rest.IndexOf('/', StringComparison.Ordinal);
            var authority = slash < 0 ? rest : rest[..slash];
            var at = authority.LastIndexOf('@');
            user = at < 0 ? null : authority[..at];
        }
        else if (IsScp(value))
        {
            user = value[..value.IndexOf('@', StringComparison.Ordinal)];
        }
        if (user is not null && DecodedUserHasColon(user))
            throw Stop("put no password in the URL — use a git credential helper or an ssh key");
    }

    public static string NameOf(string url, string? given)
    {
        ArgumentNullException.ThrowIfNull(url);
        var trimmed = url.TrimEnd('/');
        var segment = trimmed[(Math.Max(trimmed.LastIndexOf('/'), trimmed.LastIndexOf(':')) + 1)..];
        if (segment.EndsWith(".git", StringComparison.OrdinalIgnoreCase))
            segment = segment[..^4];
        var candidate = given ?? segment.ToLowerInvariant();
        if (!JobNames.IsJobName(candidate))
            throw Stop($"cannot use \"{given ?? segment}\" as a source name — give one with --name");
        return candidate;
    }

    /// <summary>The first git stderr line with the given URL shown through DisplayUrl and every user:password part of a URL dropped.</summary>
    public static string GitLine(string stderr, string url)
    {
        ArgumentNullException.ThrowIfNull(stderr);
        ArgumentNullException.ThrowIfNull(url);
        var line = SourceGit.FirstLine(stderr).Replace(url, DisplayUrl(url), StringComparison.Ordinal);
        var builder = new StringBuilder(line.Length);
        var at = 0;
        while (line.IndexOf("://", at, StringComparison.Ordinal) is var scheme and >= 0)
        {
            var start = scheme + 3;
            var end = start;
            while (end < line.Length && line[end] is not ('/' or ' ' or '\t' or '\'' or '"'))
                end++;
            var authority = line.AsSpan(start, end - start);
            var sign = authority.LastIndexOf('@');
            builder.Append(line, at, start - at);
            builder.Append(sign >= 0 && authority[..sign].Contains(':') ? authority[(sign + 1)..] : authority);
            at = end;
        }
        return builder.Append(line, at, line.Length - at).ToString();
    }

    /// <summary>The length of a leading /^[a-z][a-z0-9+.-]*:\/\//i match, or 0.</summary>
    public static int SchemeLength(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        if (value.Length == 0 || !char.IsAsciiLetter(value[0]))
            return 0;
        var at = 1;
        while (at < value.Length && IsSchemeChar(value[at]))
            at++;
        return value.AsSpan(at).StartsWith("://", StringComparison.Ordinal) ? at + 3 : 0;
    }

    /// <summary>True for /^[^/\\]+@[^/\\:]+:/.</summary>
    public static bool IsScp(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        for (var at = 0; at < value.Length; at++)
        {
            var c = value[at];
            if (c is '/' or '\\')
                return false;
            if (c != '@' || at == 0)
                continue;
            var host = at + 1;
            while (host < value.Length && value[host] is not ('/' or '\\' or ':'))
                host++;
            if (host > at + 1 && host < value.Length && value[host] == ':')
                return true;
        }
        return false;
    }

    private static bool IsSchemeChar(char c) => char.IsAsciiLetterOrDigit(c) || c is '+' or '.' or '-';

    private static int HelperLength(string value)
    {
        var at = 0;
        while (at < value.Length && IsSchemeChar(value[at]))
            at++;
        return at > 0 && value.AsSpan(at).StartsWith("::", StringComparison.Ordinal) ? at : 0;
    }

    private static bool IsDrive(string value) => value.Length >= 3 && char.IsAsciiLetter(value[0]) && value[1] == ':' && value[2] is '\\' or '/';

    private static bool DecodedUserHasColon(string user) =>
        user.Contains(':', StringComparison.Ordinal) || user.Contains("%3a", StringComparison.OrdinalIgnoreCase);
}

using System.Globalization;
using Dg.Core.Output;
using Dg.Core.Paths;

namespace Dg.Phone.Listener;

public enum DisplaceOutcome
{
    Displaced,
    Restored,
    Missed,
}

public sealed record LockSeams(
    Func<int, HolderVerdict>? Verdict = null,
    Func<string, string, LinkResult>? Link = null,
    Action<string>? Log = null,
    TimeProvider? Time = null
);

public static class LockClaim
{
    private const long GraceMs = 1000;
    private const int Attempts = 5;
    private const int UnknownWaitMs = 20;

    public static string PathIn(DgPaths paths) => Path.Join(paths.PhoneRoot, "listener.lock");

    public static bool Claim(DgPaths paths, int pid, LockSeams? seams = null)
    {
        ArgumentNullException.ThrowIfNull(paths);
        var verdict = seams?.Verdict ?? LockHolder.Verdict;
        var link = seams?.Link ?? LockHardLink.Create;
        var log = seams?.Log ?? WriteStderr;
        var time = seams?.Time ?? TimeProvider.System;
        PidFile.EnsurePrivateDir(paths.PhoneRoot);
        var path = PathIn(paths);
        var temp = $"{path}.{pid}.claim";
        WritePrivate(temp, pid.ToString(CultureInfo.InvariantCulture));
        var announcedTakeover = false;
        var sawUnknown = false;
        string? unknownReason = null;
        try
        {
            for (var attempt = 0; attempt < Attempts; attempt++)
            {
                if (ClaimExclusive(temp, path, pid, link))
                    return true;
                var seen = Inspect(path, pid, verdict, time);
                if (seen.Kind == ClaimKind.Mine)
                    return true;
                if (seen.Kind == ClaimKind.Held)
                {
                    LogLost(log, seen.Holder, pid);
                    return false;
                }
                if (seen.Kind == ClaimKind.Unknown)
                {
                    sawUnknown = true;
                    unknownReason = seen.Reason ?? unknownReason;
                    Thread.Sleep(UnknownWaitMs);
                    continue;
                }
                var before = ReadRaw(path);
                var again = Inspect(path, pid, verdict, time);
                if (again.Kind == ClaimKind.Mine)
                    return true;
                if (again.Kind == ClaimKind.Held)
                {
                    LogLost(log, again.Holder, pid);
                    return false;
                }
                if (again.Kind == ClaimKind.Unknown)
                {
                    sawUnknown = true;
                    unknownReason = again.Reason ?? unknownReason;
                    Thread.Sleep(UnknownWaitMs);
                    continue;
                }
                if (before is null || ReadRaw(path) != before)
                    continue;
                var aside = $"{path}.{pid}.{attempt}.stale";
                if (DisplaceStale(path, before, aside, link) != DisplaceOutcome.Displaced)
                    continue;
                if (!announcedTakeover)
                {
                    log(
                        $"phone: listener lock held by {(again.Holder.Length == 0 ? "an empty file" : again.Holder)} is not a live phone listener; taking over"
                    );
                    announcedTakeover = true;
                }
            }
        }
        finally
        {
            DeleteQuietly(temp);
        }
        log(
            unknownReason is not null
                ? $"phone: listener claim lost; could not read the lock file ({unknownReason}); leaving its lock; pid {pid} is exiting"
            : sawUnknown
                ? $"phone: listener claim lost; could not read the holder's command line; leaving its lock; pid {pid} is exiting"
            : $"phone: listener claim lost; pid {pid} is exiting"
        );
        return false;
    }

    public static void Release(DgPaths paths, int pid)
    {
        ArgumentNullException.ThrowIfNull(paths);
        var path = PathIn(paths);
        if (!File.Exists(path))
            return;
        try
        {
            if (
                long.TryParse(
                    File.ReadAllText(path).Trim(),
                    NumberStyles.AllowLeadingSign,
                    CultureInfo.InvariantCulture,
                    out var holder
                )
                && holder == pid
            )
                File.Delete(path);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    public static DisplaceOutcome DisplaceStale(
        string path,
        string expected,
        string aside,
        Func<string, string, LinkResult>? link = null
    )
    {
        var put = link ?? LockHardLink.Create;
        try
        {
            File.Move(path, aside, overwrite: true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return DisplaceOutcome.Missed;
        }
        if (ReadRaw(aside) != expected)
        {
            if (put(aside, path) == LinkResult.Failed)
            {
                try
                {
                    File.Move(aside, path, overwrite: false);
                }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            }
            DeleteQuietly(aside);
            return DisplaceOutcome.Restored;
        }
        DeleteQuietly(aside);
        return DisplaceOutcome.Displaced;
    }

    private enum ClaimKind
    {
        Mine,
        Held,
        Unknown,
        Stale,
    }

    private readonly record struct ClaimView(ClaimKind Kind, string Holder, string? Reason = null);

    private static ClaimView Inspect(
        string path,
        int pid,
        Func<int, HolderVerdict> verdict,
        TimeProvider time
    )
    {
        string raw;
        double ageMs;
        try
        {
            raw = File.ReadAllText(path);
            ageMs = AgeMs(path, time);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            var reason = ErrorCode(e, path);
            try
            {
                ageMs = AgeMs(path, time);
            }
            catch (Exception stat) when (stat is IOException or UnauthorizedAccessException)
            {
                return new ClaimView(ClaimKind.Stale, "");
            }
            return ageMs < GraceMs
                ? new ClaimView(ClaimKind.Held, "")
                : new ClaimView(ClaimKind.Unknown, "", reason);
        }
        var holder = raw.Trim();
        if (
            !long.TryParse(
                holder,
                NumberStyles.AllowLeadingSign,
                CultureInfo.InvariantCulture,
                out var parsed
            )
            || parsed <= 0
        )
        {
            return ageMs < GraceMs
                ? new ClaimView(ClaimKind.Held, holder)
                : new ClaimView(ClaimKind.Stale, holder);
        }
        if (parsed == pid)
            return new ClaimView(ClaimKind.Mine, holder);
        if (parsed > int.MaxValue)
            return new ClaimView(ClaimKind.Stale, holder);
        return verdict((int)parsed) switch
        {
            HolderVerdict.Ours => new ClaimView(ClaimKind.Held, holder),
            HolderVerdict.Unknown => new ClaimView(ClaimKind.Unknown, holder),
            _ => new ClaimView(ClaimKind.Stale, holder),
        };
    }

    private static bool ClaimExclusive(
        string temp,
        string path,
        int pid,
        Func<string, string, LinkResult> link
    )
    {
        switch (link(temp, path))
        {
            case LinkResult.Created:
                return true;
            case LinkResult.Exists:
                return false;
        }
        try
        {
            using var stream = new FileStream(path, PrivateOptions(FileMode.CreateNew));
            stream.Write(
                System.Text.Encoding.ASCII.GetBytes(pid.ToString(CultureInfo.InvariantCulture))
            );
            return true;
        }
        catch (IOException) when (File.Exists(path) || Directory.Exists(path))
        {
            return false;
        }
    }

    private static void WritePrivate(string path, string content)
    {
        using var stream = new FileStream(path, PrivateOptions(FileMode.Create));
        stream.Write(System.Text.Encoding.ASCII.GetBytes(content));
    }

    private static FileStreamOptions PrivateOptions(FileMode mode)
    {
        var options = new FileStreamOptions
        {
            Mode = mode,
            Access = FileAccess.Write,
            Share = FileShare.None,
        };
        if (!OperatingSystem.IsWindows())
            options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        return options;
    }

    private static string? ReadRaw(string path)
    {
        try
        {
            return File.ReadAllText(path);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static double AgeMs(string path, TimeProvider time)
    {
        _ = File.GetAttributes(path);
        return time.GetUtcNow().ToUnixTimeMilliseconds()
            - new DateTimeOffset(File.GetLastWriteTimeUtc(path)).ToUnixTimeMilliseconds();
    }

    private static void DeleteQuietly(string path)
    {
        try
        {
            File.Delete(path);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    private static string ErrorCode(Exception e, string path) =>
        Directory.Exists(path) ? "EISDIR"
        : e is UnauthorizedAccessException ? "EACCES"
        : e is FileNotFoundException or DirectoryNotFoundException ? "ENOENT"
        : "EIO";

    private static void LogLost(Action<string> log, string holder, int pid) =>
        log(
            $"phone: listener claim lost to {(holder.Length == 0 ? "an unreadable lock" : holder)}; pid {pid} is exiting"
        );

    private static void WriteStderr(string line) => OutputWriter.Err.WriteLine(line);
}

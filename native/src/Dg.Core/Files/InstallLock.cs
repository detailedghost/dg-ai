using System.Globalization;
using Dg.Core.Process;

namespace Dg.Core.Files;

public static class InstallLock
{
    private const int EmptyGraceMs = 2000;
    private const int GuardStaleMs = 5000;
    private const FileShare Shared = FileShare.ReadWrite | FileShare.Delete;

    private enum Attempt
    {
        Acquired,
        Retry,
        Wait,
    }

    private readonly record struct Owner(int Pid, string? ProcStart);

    public static async ValueTask<T> WithAsync<T>(
        string root,
        Func<ValueTask<T>> body,
        InstallLockOptions? options = null,
        CancellationToken ct = default
    )
    {
        ArgumentNullException.ThrowIfNull(body);
        options ??= new InstallLockOptions();
        var (lockPath, token) = Prepare(root, options);
        for (var n = 0; n < options.Tries; n++)
        {
            ct.ThrowIfCancellationRequested();
            var state = Try(lockPath, token);
            if (state == Attempt.Acquired)
            {
                try
                {
                    return await body().ConfigureAwait(false);
                }
                finally
                {
                    Release(lockPath, token);
                }
            }
            if (state == Attempt.Wait)
                await Task.Delay(options.Wait, options.Time, ct).ConfigureAwait(false);
        }
        throw Held(lockPath);
    }

    public static T With<T>(string root, Func<T> body, InstallLockOptions? options = null)
    {
        ArgumentNullException.ThrowIfNull(body);
        options ??= new InstallLockOptions();
        var (lockPath, token) = Prepare(root, options);
        for (var n = 0; n < options.Tries; n++)
        {
            var state = Try(lockPath, token);
            if (state == Attempt.Acquired)
            {
                try
                {
                    return body();
                }
                finally
                {
                    Release(lockPath, token);
                }
            }
            if (state == Attempt.Wait)
                Thread.Sleep(options.Wait);
        }
        throw Held(lockPath);
    }

    private static (string LockPath, string Token) Prepare(string root, InstallLockOptions options)
    {
        ArgumentException.ThrowIfNullOrEmpty(root);
        Directory.CreateDirectory(root);
        var pid = Environment.ProcessId;
        var token = string.Create(
            CultureInfo.InvariantCulture,
            $"{pid}:{PidProbe.StartTime(pid)}:{Guid.NewGuid():D}"
        );
        return (Path.Combine(root, options.FileName), token);
    }

    private static Attempt Try(string lockPath, string token)
    {
        if (TryCreate(lockPath, token))
            return Attempt.Acquired;
        try
        {
            if (IsStale(ReadText(lockPath), WrittenUtc(lockPath)) && ReclaimIfStale(lockPath, token))
                return Attempt.Retry;
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
            return Attempt.Retry;
        }
        catch (UnauthorizedAccessException) when (OperatingSystem.IsWindows())
        {
            return Attempt.Wait;
        }
        return Attempt.Wait;
    }

    private static bool TryCreate(string path, string token)
    {
        try
        {
            using var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, Shared);
            stream.Write(System.Text.Encoding.UTF8.GetBytes(token));
            return true;
        }
        catch (Exception ex) when (IsHeld(ex, path))
        {
            return false;
        }
    }

    private static bool IsHeld(Exception ex, string path) =>
        Directory.Exists(Path.GetDirectoryName(path))
        && (ex is IOException || (ex is UnauthorizedAccessException && OperatingSystem.IsWindows()));

    private static bool TryGuard(string guard, string token)
    {
        if (TryCreate(guard, token))
            return true;
        try
        {
            if ((DateTime.UtcNow - WrittenUtc(guard)).TotalMilliseconds > GuardStaleMs)
                File.Delete(guard);
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
        }
        return TryCreate(guard, token);
    }

    private static bool ReclaimIfStale(string lockPath, string token)
    {
        var guard = $"{lockPath}.reclaim";
        if (!TryGuard(guard, token))
            return false;
        try
        {
            if (IsStale(ReadText(lockPath), WrittenUtc(lockPath)))
                File.Delete(lockPath);
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
        }
        finally
        {
            Release(guard, token);
        }
        return true;
    }

    internal static DateTime WrittenUtc(string path)
    {
        var written = File.GetLastWriteTimeUtc(path);
        return written == DateTime.FromFileTimeUtc(0) ? throw new FileNotFoundException(null, path) : written;
    }

    private static string ReadText(string path)
    {
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, Shared);
        using var reader = new StreamReader(stream, System.Text.Encoding.UTF8);
        return reader.ReadToEnd();
    }

    private static void Release(string path, string token)
    {
        try
        {
            if (ReadText(path) == token)
                File.Delete(path);
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException || (ex is UnauthorizedAccessException && OperatingSystem.IsWindows()))
        {
        }
    }

    private static bool IsStale(string body, DateTime writtenUtc) =>
        ParseOwner(body) is { } owner
            ? !(PidProbe.IsAlive(owner.Pid) && (owner.ProcStart is null || PidProbe.StartTime(owner.Pid) is not { } start || start == owner.ProcStart))
            : (DateTime.UtcNow - writtenUtc).TotalMilliseconds > EmptyGraceMs;

    private static Owner? ParseOwner(string body)
    {
        var parts = body.Split(':');
        return int.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out var pid) && pid > 1
            ? new Owner(pid, parts.Length > 1 && parts[1].Length > 0 ? parts[1] : null)
            : null;
    }

    private static InstallLockHeldException Held(string lockPath)
    {
        string body;
        try
        {
            body = ReadText(lockPath);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            body = "";
        }
        var by = ParseOwner(body) is { } owner ? string.Create(CultureInfo.InvariantCulture, $" by pid {owner.Pid}") : "";
        return new InstallLockHeldException(
            $"{lockPath} is held{by}; wait for that install to finish or remove the file if it is not running"
        );
    }
}

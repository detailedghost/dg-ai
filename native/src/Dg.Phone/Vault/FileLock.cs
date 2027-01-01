using System.Net;
using System.Text;
using System.Security.Cryptography;
using System.Text.Json;
using Dg.Phone.Crypto;
using Dg.Phone.Files;
using Dg.Phone.Listener;

namespace Dg.Phone.Vault;

internal static class FileLock
{
    private const long StaleMs = 30_000;
    private const int WaitMs = 50;
    private const int HeartbeatMs = (int)(StaleMs / 3);

    private static int s_breaks;
    private static string? s_ownStart;
    private static bool s_ownStartRead;

    public static IDisposable? TryAcquire(
        string root,
        string name,
        Func<int, string?>? readStart = null,
        LockMoveSeams? seams = null
    )
    {
        ArgumentNullException.ThrowIfNull(root);
        ArgumentNullException.ThrowIfNull(name);
        readStart ??= ProcessStart;
        PrivateFile.EnsureDir(root);
        var path = Path.Join(root, name);
        if (LockGuard.TryAcquire($"{path}.guard") is not { } guard)
            return null;
        IDisposable? taken = null;
        try
        {
            taken = TakeFile(path, guard, readStart, seams);
        }
        finally
        {
            if (taken is null)
                guard.Dispose();
        }
        return taken;
    }

    private static Release? TakeFile(string path, LockGuard guard, Func<int, string?> readStart, LockMoveSeams? seams)
    {
        var token = Token(readStart(Environment.ProcessId));
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                using var stream = new FileStream(path, PrivateFile.Options(FileMode.CreateNew));
                stream.Write(Encoding.UTF8.GetBytes(token));
                return new Release(path, token, guard);
            }
            catch (IOException) when (File.Exists(path))
            {
                if (Stale(path, readStart) is { } stale)
                    BreakStale(path, stale, seams);
                return null;
            }
            catch (IOException) when (attempt == 0) { }
        }
    }

    public static T WithSync<T>(string root, string name, string busy, Func<T> work)
    {
        var giveUp = Environment.TickCount64 + (2 * StaleMs);
        while (true)
        {
            using var release = TryAcquire(root, name);
            if (release is not null)
                return work();
            if (Environment.TickCount64 >= giveUp)
                throw new IOException(busy);
            Thread.Sleep(WaitMs);
        }
    }

    public static async ValueTask<T> WithAsync<T>(
        string root,
        string name,
        string busy,
        Func<ValueTask<T>> work,
        CancellationToken cancellationToken,
        TimeSpan? wait = null
    )
    {
        var giveUp = Environment.TickCount64 + (wait is { } limit ? (long)limit.TotalMilliseconds : 2 * StaleMs);
        while (true)
        {
            var release = TryAcquire(root, name);
            if (release is not null)
            {
                using (release)
                {
                    using var beat = new Timer(
                        _ => Touch(Path.Join(root, name)),
                        null,
                        HeartbeatMs,
                        HeartbeatMs
                    );
                    return await work();
                }
            }
            if (Environment.TickCount64 >= giveUp)
                throw new IOException(busy);
            await Task.Delay(WaitMs, cancellationToken);
        }
    }

    internal static string? ProcessStart(int pid)
    {
        if (pid != Environment.ProcessId)
            return ReadStart(pid);
        if (!s_ownStartRead)
        {
            s_ownStart = ReadStart(pid);
            s_ownStartRead = true;
        }
        return s_ownStart;
    }

    private static string Token(string? start)
    {
        var builder = new StringBuilder("{\"pid\":").Append(Environment.ProcessId).Append(",\"host\":");
        EventId.AppendString(builder, Dns.GetHostName());
        if (start is not null)
        {
            builder.Append(",\"start\":");
            EventId.AppendString(builder, start);
        }
        builder.Append(",\"id\":\"").Append(Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(8)));
        return builder.Append("\"}").ToString();
    }

    private static string? ReadStart(int pid)
    {
        try
        {
            if (OperatingSystem.IsLinux())
            {
                var stat = File.ReadAllText($"/proc/{pid}/stat");
                var fields = stat[(stat.LastIndexOf(')') + 2)..].Split(' ');
                return fields.Length > 19 && fields[19].Length > 0 ? fields[19] : null;
            }
            if (OperatingSystem.IsWindows())
            {
                using var process = System.Diagnostics.Process.GetProcessById(pid);
                return WindowsStartTicks(process.StartTime);
            }
            var text = SystemTool.Capture(
                "ps",
                ["-o", "lstart=", "-p", pid.ToString(System.Globalization.CultureInfo.InvariantCulture)]
            )?.Trim();
            return string.IsNullOrEmpty(text) ? null : text;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.ComponentModel.Win32Exception or InvalidOperationException or ArgumentException)
        {
            return null;
        }
    }

    /// <summary>Invariant-culture UTC ticks of <paramref name="start"/>, the same text the Bun reader records from <c>Process.StartTime</c>.</summary>
    internal static string WindowsStartTicks(DateTime start) =>
        start.ToUniversalTime().Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture);

    private static bool? HolderAlive(string content, Func<int, string?> readStart)
    {
        try
        {
            using var document = JsonDocument.Parse(content);
            var root = document.RootElement;
            if (
                root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("pid", out var pidValue)
                || pidValue.ValueKind != JsonValueKind.Number
                || !pidValue.TryGetInt32(out var pid)
                || pid <= 0
                || !root.TryGetProperty("host", out var host)
                || host.ValueKind != JsonValueKind.String
                || host.GetString() != Dns.GetHostName()
            )
                return null;
            if (!LockHolder.IsAlive(pid))
                return false;
            var start = root.TryGetProperty("start", out var recorded) && recorded.ValueKind == JsonValueKind.String
                ? recorded.GetString()
                : null;
            var current = start is null ? null : readStart(pid);
            return current is null || current == start;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private readonly record struct LockSeen(string Content, DateTime WrittenUtc);

    private static LockSeen See(string path) =>
        new(File.ReadAllText(path), File.GetLastWriteTimeUtc(path));

    private static LockSeen? Stale(string path, Func<int, string?> readStart)
    {
        try
        {
            var seen = See(path);
            var alive = HolderAlive(seen.Content, readStart);
            var isStale = alive is { } known
                ? !known
                : DateTime.UtcNow - seen.WrittenUtc >= TimeSpan.FromMilliseconds(StaleMs);
            return isStale ? seen : null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static void BreakStale(string path, LockSeen stale, LockMoveSeams? seams)
    {
        var aside = $"{path}.{Environment.ProcessId}.{Interlocked.Increment(ref s_breaks)}";
        try
        {
            if (See(path) != stale)
                return;
            seams?.BeforeMove?.Invoke();
            File.Move(path, aside);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return;
        }
        try
        {
            seams?.AfterMove?.Invoke();
            var moved = See(aside);
            if (moved != stale)
            {
                try
                {
                    using var restored = new FileStream(path, PrivateFile.Options(FileMode.CreateNew));
                    restored.Write(Encoding.UTF8.GetBytes(moved.Content));
                }
                catch (IOException) { }
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        finally
        {
            File.Delete(aside);
        }
    }

    private static void Touch(string path)
    {
        try
        {
            File.SetLastWriteTimeUtc(path, DateTime.UtcNow);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    private sealed class Release(string path, string token, LockGuard guard) : IDisposable
    {
        public void Dispose()
        {
            try
            {
                if (File.ReadAllText(path) == token)
                    File.Delete(path);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            finally
            {
                guard.Dispose();
            }
        }
    }
}

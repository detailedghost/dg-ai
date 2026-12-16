using System.Text.Json;
using Dg.Core.Files;
using Dg.Core.Paths;

namespace Dg.Daemon.Gate;

/// <summary>Reads and writes native-starts.json under its own install lock, held only for the read and the write.</summary>
public static class BreakerStore
{
    public const string FileName = "native-starts.json";
    private const string LockName = "native-starts.lock";

    public static string PathFor(DgPaths paths)
    {
        ArgumentNullException.ThrowIfNull(paths);
        return Path.Combine(paths.DaemonDir, FileName);
    }

    public static BreakerFile Read(string path)
    {
        ArgumentException.ThrowIfNullOrEmpty(path);
        try
        {
            if (!File.Exists(path))
                return BreakerFile.Empty("");
            var json = JsonSerializer.Deserialize(PrivateFile.ReadAllBytes(path), GateJsonContext.Default.BreakerJson);
            return json is { Version: { } version, Starts: { } starts, Open: { } open }
                ? new BreakerFile(version, starts, open)
                : BreakerFile.Empty("");
        }
        catch (Exception ex) when (ex is JsonException or IOException or UnauthorizedAccessException)
        {
            return BreakerFile.Empty("");
        }
    }

    public static ValueTask<BreakerDecision> BeginAsync(DgPaths paths, TimeProvider time, string version, bool force, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(time);
        return UpdateAsync(
            paths,
            path =>
            {
                var decision = Breaker.Evaluate(Read(path), time.GetUtcNow().ToUnixTimeMilliseconds(), version, force);
                return (decision.File, decision);
            },
            ct
        );
    }

    public static ValueTask<BreakerFile> ForgetAsync(DgPaths paths, long startMs, CancellationToken ct) =>
        UpdateAsync(
            paths,
            path =>
            {
                var file = Breaker.Forget(Read(path), startMs);
                return (file, file);
            },
            ct
        );

    public static ValueTask<BreakerFile> ClearAsync(DgPaths paths, string version, CancellationToken ct) =>
        UpdateAsync(
            paths,
            _ =>
            {
                var file = BreakerFile.Empty(version);
                return (file, file);
            },
            ct
        );

    private static ValueTask<T> UpdateAsync<T>(DgPaths paths, Func<string, (BreakerFile? Write, T Result)> step, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(paths);
        if (!Directory.Exists(paths.DaemonDir))
            PrivateFile.EnsureDirectory(paths.DaemonDir);
        var path = PathFor(paths);
        return InstallLock.WithAsync(
            paths.DaemonDir,
            () =>
            {
                var (write, result) = step(path);
                if (write is not null)
                    Write(path, write);
                return ValueTask.FromResult(result);
            },
            new InstallLockOptions { FileName = LockName },
            ct
        );
    }

    private static void Write(string path, BreakerFile file) =>
        PrivateFile.WriteAtomic(
            path,
            JsonSerializer.SerializeToUtf8Bytes(
                new BreakerJson
                {
                    Version = file.Version,
                    Starts = [.. file.Starts],
                    Open = file.Open,
                },
                GateJsonContext.Default.BreakerJson
            )
        );
}

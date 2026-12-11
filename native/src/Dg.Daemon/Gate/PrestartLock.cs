using Dg.Core.Files;
using Dg.Core.Paths;

namespace Dg.Daemon.Gate;

public static class PrestartLock
{
    public const string FileName = "native-prestart.lock";

    private static readonly TimeSpan Wait = TimeSpan.FromMilliseconds(50);

    public static TimeSpan Timeout { get; } = TimeSpan.FromMilliseconds(15_000);

    public static string PathFor(DgPaths paths)
    {
        ArgumentNullException.ThrowIfNull(paths);
        return Path.Combine(paths.StateDir, FileName);
    }

    public static ValueTask<T> WithAsync<T>(
        DgPaths paths,
        Func<ValueTask<T>> body,
        TimeProvider time,
        CancellationToken ct
    )
    {
        ArgumentNullException.ThrowIfNull(paths);
        if (!Directory.Exists(paths.StateDir))
            PrivateFile.EnsureDirectory(paths.StateDir);
        return InstallLock.WithAsync(
            paths.StateDir,
            body,
            new InstallLockOptions
            {
                Tries = (int)(Timeout / Wait),
                Wait = Wait,
                FileName = FileName,
                Time = time,
            },
            ct
        );
    }
}

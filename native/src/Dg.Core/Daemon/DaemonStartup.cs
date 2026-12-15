using System.Globalization;
using Dg.Core.Paths;

namespace Dg.Core.Daemon;

/// <summary>Port of the start helpers of daemon-start.ts and pidfile.ts.</summary>
public static class DaemonStartup
{
    public static readonly TimeSpan StartupTimeout = TimeSpan.FromMilliseconds(15_000);

    public static readonly TimeSpan PollInterval = TimeSpan.FromMilliseconds(100);

    public static string LoopbackHostHeader(int port) => string.Create(CultureInfo.InvariantCulture, $"127.0.0.1:{port}");

    /// <summary>Polls until a pid file with a new instanceId answers /healthz; null at the timeout.</summary>
    public static async Task<DaemonHandle?> WaitForFreshAsync(
        DgPaths paths,
        string? previousInstanceId,
        TimeSpan timeout,
        TimeProvider time,
        ILoopbackHttp http,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(paths);
        ArgumentNullException.ThrowIfNull(time);
        var deadline = time.GetUtcNow() + timeout;
        while (time.GetUtcNow() < deadline)
        {
            if (
                PidFile.Read(paths.PidPath) is { } handle
                && handle.InstanceId != previousInstanceId
                && await DaemonLiveness.IsLiveAsync(handle, http, cancellationToken).ConfigureAwait(false)
            )
                return handle;
            await Task.Delay(PollInterval, time, cancellationToken).ConfigureAwait(false);
        }
        return null;
    }
}

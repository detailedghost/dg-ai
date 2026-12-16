using Dg.Core.Daemon;

namespace Dg.Daemon.Serve;

public static class BindRival
{
    public static readonly TimeSpan Budget = TimeSpan.FromMilliseconds(500);
    public static readonly TimeSpan Poll = TimeSpan.FromMilliseconds(20);

    public static async Task<DaemonHandle?> AwaitAsync(string pidPath, TimeProvider time, CancellationToken ct)
    {
        var started = time.GetTimestamp();
        while (true)
        {
            var handle = PidFile.Read(pidPath);
            if (handle is not null && await DaemonLiveness.IsLiveAsync(handle, null, ct).ConfigureAwait(false))
                return handle;
            if (time.GetElapsedTime(started) >= Budget)
                return null;
            await Task.Delay(Poll, time, ct).ConfigureAwait(false);
        }
    }
}

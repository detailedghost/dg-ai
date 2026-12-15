using Dg.Core.Output;
using Dg.Core.Paths;

namespace Dg.Core.Daemon;

public sealed record LiveDaemon(DaemonHandle Handle, bool Live);

/// <summary>Port of resolveLiveDaemon of pidfile.ts.</summary>
public static class DaemonResolver
{
    public static async Task<LiveDaemon?> ResolveLiveAsync(
        DgPaths paths,
        IProcessControl control,
        OutputWriter output,
        ILoopbackHttp http,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(paths);
        ArgumentNullException.ThrowIfNull(control);
        ArgumentNullException.ThrowIfNull(output);
        var handle = PidFile.Read(paths.PidPath);
        if (handle is null)
        {
            Say(output, "dg daemon: no live daemon");
            return null;
        }
        if (await DaemonLiveness.IsLiveAsync(handle, http, cancellationToken).ConfigureAwait(false))
            return new LiveDaemon(handle, true);
        if (ProcessSignals.IsAlive(handle.Pid, control))
            return new LiveDaemon(handle, false);
        PidFile.RemoveOwnedBy(paths.PidPath, handle.Pid, handle.InstanceId);
        Say(output, "dg daemon: no live daemon (stale pid file removed)");
        return null;
    }

    private static void Say(OutputWriter output, string line)
    {
        output.WriteLine(line);
        output.Flush();
    }
}

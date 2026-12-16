using Dg.Daemon.Config;

namespace Dg.Daemon.Commands;

/// <summary>Port of commands/origin.ts.</summary>
public static class OriginVerb
{
    public static int Show(LifecycleHost host)
    {
        ArgumentNullException.ThrowIfNull(host);
        host.Say(OriginPin.Get(host.Paths.DaemonConfigPath) ?? "no origin pinned yet");
        return 0;
    }

    public static int Clear(LifecycleHost host)
    {
        ArgumentNullException.ThrowIfNull(host);
        OriginPin.Clear(host.Paths.DaemonConfigPath);
        host.Say("cleared the pinned extension origin");
        return 0;
    }
}

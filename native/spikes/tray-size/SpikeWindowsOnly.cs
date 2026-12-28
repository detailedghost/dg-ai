namespace Dg.Spikes.Tray;

internal static class SpikeWindowsOnly
{
    public static int Run(string text) => text.Length + Environment.ProcessId;
}

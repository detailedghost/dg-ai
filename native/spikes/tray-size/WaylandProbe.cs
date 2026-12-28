#if SPIKE_WAYLAND
using Dg.Spikes.Wayland;

namespace Dg.Spikes.Tray;

internal static class WaylandProbe
{
    public static int Run()
    {
        using var client = new WaylandClient(WaylandConnection.Connect(), Console.Error.WriteLine);
        if (client.Init() is { } problem)
        {
            Console.Error.WriteLine(problem);
            return 4;
        }
        client.Open(new PanelOptions());
        client.Pump(1000, () => client.LastShowMs >= 0);
        client.Close();
        return 0;
    }
}
#endif

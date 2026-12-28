using System.Diagnostics;

namespace Dg.Spikes.Tests;

public sealed class PrivateBus : IDisposable
{
    private readonly Process process;

    public PrivateBus()
    {
        var info = new ProcessStartInfo("dbus-daemon", ["--session", "--nofork", "--print-address=1"])
        {
            RedirectStandardOutput = true,
            UseShellExecute = false,
        };
        info.Environment.Remove("DBUS_SESSION_BUS_ADDRESS");
        process = Process.Start(info) ?? throw new InvalidOperationException("dbus-daemon did not start");
        Address = process.StandardOutput.ReadLine() ?? throw new InvalidOperationException("dbus-daemon printed no address");
    }

    public string Address { get; }

    public void Dispose()
    {
        process.Kill();
        process.WaitForExit();
        process.Dispose();
    }
}

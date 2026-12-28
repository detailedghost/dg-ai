using System.Runtime.InteropServices;
using Dg.Core.Abstractions;

namespace Dg.Spikes.Tray;

public sealed class TrayStubCommand : ICommand
{
    public string Name => "tray";

    public async ValueTask<int> RunAsync(ReadOnlyMemory<string> args, CancellationToken ct)
    {
        if (OperatingSystem.IsWindows())
        {
            return SpikeWindowsOnly.Run("windows");
        }
#if SPIKE_WAYLAND
        if (args.Span is ["--wayland"])
        {
            return WaylandProbe.Run();
        }
#endif
        var state = Environment.GetEnvironmentVariable("DG_HOME") ?? Path.Join(Environment.GetEnvironmentVariable("HOME"), ".dg");
        var lockPath = Path.Join(state, "tray", "tray.lock");
        using var held = TrayLock.TryTake(lockPath);
        if (held is null)
        {
            Console.Error.WriteLine($"dg tray: already running ({TrayLock.ReadHolder(lockPath)}).");
            return 0;
        }
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        Console.CancelKeyPress += (_, e) =>
        {
            e.Cancel = true;
            stop.Cancel();
        };
        PosixSignalRegistration.Create(PosixSignal.SIGTERM, _ => stop.Cancel());
        await using var host = CreateHost();
        if (host is not null)
        {
            await host.StartAsync(new SniItem(), stop.Token);
        }
        Console.Error.WriteLine("dg tray: stub ready");
        try
        {
            await Task.Delay(Timeout.Infinite, stop.Token);
        }
        catch (OperationCanceledException) { }
        return 0;
    }

    public static ISniHost? CreateHost(string? busAddress = null)
    {
#if SPIKE_TMDS
        return new TmdsHost(busAddress);
#elif SPIKE_OWN
        return new OwnHost(busAddress);
#else
        return null;
#endif
    }
}

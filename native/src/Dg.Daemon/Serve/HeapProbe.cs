using System.Globalization;
using System.Runtime.InteropServices;

namespace Dg.Daemon.Serve;

/// <summary>The heap-probe-preload.ts contract of heap-leak.spec.ts: on SIGUSR2, a settled heap reading goes to DG_HEAP_PROBE_OUT.</summary>
public static class HeapProbe
{
    private const int LinuxSigUsr2 = 12;
    private const int MacSigUsr2 = 31;

    public static IDisposable? Install(IReadOnlyDictionary<string, string?> env)
    {
        ArgumentNullException.ThrowIfNull(env);
        if (OperatingSystem.IsWindows() || !env.TryGetValue("DG_HEAP_PROBE_OUT", out var output) || string.IsNullOrEmpty(output))
            return null;
        var signal = (PosixSignal)(OperatingSystem.IsMacOS() ? MacSigUsr2 : LinuxSigUsr2);
        return PosixSignalRegistration.Create(signal, context =>
        {
            context.Cancel = true;
            _ = Task.Run(() => Write(output));
        });
    }

    private static void Write(string output)
    {
        GC.Collect(GC.MaxGeneration, GCCollectionMode.Forced, blocking: true, compacting: true);
        GC.WaitForPendingFinalizers();
        GC.Collect(GC.MaxGeneration, GCCollectionMode.Forced, blocking: true, compacting: true);
        var heap = GC.GetTotalMemory(forceFullCollection: false);
        var temp = output + ".tmp";
        File.WriteAllText(temp, string.Create(CultureInfo.InvariantCulture, $"{{\"heap\":{heap},\"objects\":0}}"));
        File.Move(temp, output, overwrite: true);
    }
}

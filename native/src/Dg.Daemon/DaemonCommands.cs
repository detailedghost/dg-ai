using System.Net.Sockets;
using System.Runtime.InteropServices;
using Dg.Core.Abstractions;
using Dg.Core.Output;
using Dg.Daemon.Serve;

namespace Dg.Daemon;

public static class DaemonCommands
{
    public static ICommand[] Create(IReadOnlyDictionary<string, string?> env, OutputWriter error)
    {
        ArgumentNullException.ThrowIfNull(env);
        return [new DaemonServeCommand(env, error)];
    }
}

internal sealed class DaemonServeCommand(IReadOnlyDictionary<string, string?> env, OutputWriter error) : ICommand
{
    public string Name => "daemon serve";

    public async ValueTask<int> RunAsync(ReadOnlyMemory<string> args, CancellationToken ct)
    {
        if (!env.TryGetValue("DG_DAEMON_NATIVE", out var flag) || flag != "1")
            return ExitCodes.NotNative;
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        using var sigterm = PosixSignalRegistration.Create(PosixSignal.SIGTERM, context => Stop(context, stop));
        using var sigint = PosixSignalRegistration.Create(PosixSignal.SIGINT, context => Stop(context, stop));
        try
        {
            return await SpikeServe.RunAsync(env, stop.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            return 0;
        }
        catch (SocketException ex)
        {
            error.WriteLine($"dg: daemon cannot bind its port: {ex.Message}");
            error.Flush();
            return 1;
        }
    }

    private static void Stop(PosixSignalContext context, CancellationTokenSource stop)
    {
        context.Cancel = true;
        stop.Cancel();
    }
}

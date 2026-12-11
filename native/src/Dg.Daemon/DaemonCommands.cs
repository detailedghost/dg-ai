using Dg.Core.Abstractions;
using Dg.Core.Output;
using Dg.Daemon.Serve;

namespace Dg.Daemon;

public static class DaemonCommands
{
    public static ICommand[] Create(IReadOnlyDictionary<string, string?> env, OutputWriter error, ICoreRunner runner)
    {
        ArgumentNullException.ThrowIfNull(env);
        ArgumentNullException.ThrowIfNull(runner);
        return [new DaemonServeCommand(env, error, runner)];
    }
}

internal sealed class DaemonServeCommand(IReadOnlyDictionary<string, string?> env, OutputWriter error, ICoreRunner runner)
    : ICommand
{
    public string Name => "daemon serve";

    public async ValueTask<int> RunAsync(ReadOnlyMemory<string> args, CancellationToken ct)
    {
        if (!env.TryGetValue("DG_DAEMON_NATIVE", out var flag) || flag != "1")
            return ExitCodes.NotNative;
        return await DaemonServe.RunAsync(new ServeOptions(env, error) { CoreRunner = runner }, ct).ConfigureAwait(false);
    }
}

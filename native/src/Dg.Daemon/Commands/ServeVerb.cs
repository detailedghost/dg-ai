using Dg.Core.Abstractions;
using Dg.Core.Output;
using Dg.Daemon.Commands.Cli;
using Dg.Daemon.Serve;

namespace Dg.Daemon.Commands;

internal sealed class ServeVerb(IReadOnlyDictionary<string, string?> env, OutputWriter error, ICoreRunner runner) : IVerbHandler
{
    public ValueTask<int> RunAsync(CliResult.Matched parsed, CancellationToken ct) =>
        DaemonServe.RunAsync(new ServeOptions(env, error) { CoreRunner = runner }, ct);
}

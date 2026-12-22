using Dg.Core.Cli;

namespace Dg.Daemon.Commands;

public interface IVerbHandler
{
    ValueTask<int> RunAsync(CliResult.Matched parsed, CancellationToken ct);
}

using Dg.Core.Cli;
using Dg.Core.Output;

namespace Dg.Phone.Cli;

public sealed record PhoneRun(
    CliResult.Matched Parsed,
    PhoneHome Home,
    OutputWriter Output,
    OutputWriter Error,
    string Version
);

public interface IPhoneVerb
{
    ValueTask<int> RunAsync(PhoneRun run, CancellationToken ct);
}

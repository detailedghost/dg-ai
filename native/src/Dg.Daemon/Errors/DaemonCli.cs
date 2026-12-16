using Dg.Core.Output;
using Dg.Core.Redact;

namespace Dg.Daemon.Errors;

public static class DaemonCli
{
    public static int Run(Func<int> body, TextWriter stderr)
    {
        ArgumentNullException.ThrowIfNull(body);
        ArgumentNullException.ThrowIfNull(stderr);
        try
        {
            return body();
        }
        catch (Exception failure) when (failure is not OutOfMemoryException)
        {
            stderr.WriteLine(Redaction.Text($"dg daemon: {failure.Message}"));
            return failure is DaemonCliException cli ? cli.ExitCode : DaemonExitCodes.GeneralFailure;
        }
    }

    public static async ValueTask<int> RunAsync(Func<ValueTask<int>> body, OutputWriter stderr)
    {
        ArgumentNullException.ThrowIfNull(body);
        ArgumentNullException.ThrowIfNull(stderr);
        try
        {
            return await body().ConfigureAwait(false);
        }
        catch (Exception failure) when (failure is not OutOfMemoryException)
        {
            stderr.WriteLine(Redaction.Text($"dg daemon: {failure.Message}"));
            stderr.Flush();
            return failure is DaemonCliException cli ? cli.ExitCode : DaemonExitCodes.GeneralFailure;
        }
    }
}

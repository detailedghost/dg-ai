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
}

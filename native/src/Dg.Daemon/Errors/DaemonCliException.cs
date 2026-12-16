namespace Dg.Daemon.Errors;

public sealed class DaemonCliException(string message, int exitCode = DaemonExitCodes.GeneralFailure)
    : Exception(message)
{
    public int ExitCode { get; } = exitCode;
}

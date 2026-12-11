namespace Dg.Daemon.Errors;

public static class DaemonExitCodes
{
    public const int GeneralFailure = 1;
    public const int NoPortAvailable = 2;
    public const int WslNatNetworking = 3;
    public const int ProtocolMismatch = 4;
    public const int LayoutBlocked = 78;
}

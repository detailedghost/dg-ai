namespace Dg.Daemon.Runtime;

public static class OwnProcess
{
    public static int Id { get; } = Environment.ProcessId;
}

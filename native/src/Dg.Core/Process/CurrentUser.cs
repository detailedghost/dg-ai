namespace Dg.Core.Process;

public static class CurrentUser
{
    /// <summary>The uid that process.getuid gives; 0 on Windows.</summary>
    public static int Uid => OperatingSystem.IsWindows() ? 0 : (int)Posix.getuid();
}

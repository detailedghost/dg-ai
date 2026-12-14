using System.Globalization;
using Dg.Core.Process;

namespace Dg.Daemon.Tests.Rig;

internal static class ProcessAlive
{
    public static bool Is(int pid)
    {
        var procStat = string.Create(CultureInfo.InvariantCulture, $"/proc/{pid}/stat");
        if (OperatingSystem.IsLinux() && File.Exists(procStat))
        {
            try
            {
                var stat = File.ReadAllText(procStat);
                return stat[(stat.LastIndexOf(')') + 2)..][0] is not ('Z' or 'X');
            }
            catch (IOException)
            {
                return false;
            }
        }
        return PidProbe.IsAlive(pid);
    }
}

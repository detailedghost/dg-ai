using System.Runtime.InteropServices;
using Dg.Core.Process;

namespace Dg.Core.Files;

public static class HardLink
{
    public static bool TryCreate(string existing, string link)
    {
        if (OperatingSystem.IsWindows())
        {
            try
            {
                File.Move(existing, link);
                return true;
            }
            catch (IOException) when (File.Exists(link))
            {
                return false;
            }
        }
        if (Posix.link(existing, link) == 0)
            return true;
        var error = Marshal.GetLastPInvokeError();
        if (error == Posix.FileExists)
            return false;
        throw new IOException($"cannot link {link} (errno {error})");
    }
}

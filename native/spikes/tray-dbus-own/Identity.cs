using System.Runtime.InteropServices;

namespace Dg.Spikes.OwnDBus;

internal static partial class Identity
{
    [LibraryImport("libc", EntryPoint = "getuid")]
    private static partial uint GetUid();

    public static uint Uid() => GetUid();
}

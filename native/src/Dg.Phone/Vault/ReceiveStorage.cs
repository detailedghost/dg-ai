using System.Text;
using Dg.Phone.Store;

namespace Dg.Phone.Vault;

public static class ReceiveStorage
{
    public const long FilesByteCap = 200L * 1024 * 1024;

    public static long DirBytes(string dir)
    {
        long total = 0;
        foreach (var entry in new DirectoryInfo(dir).EnumerateFileSystemInfos())
            total += entry switch
            {
                { LinkTarget: { } target } => Encoding.UTF8.GetByteCount(target),
                FileInfo file => file.Length,
                _ => 0,
            };
        return total;
    }

    public static bool Full(string phoneRoot, long storedBytes)
    {
        long total = 0;
        foreach (var name in (ReadOnlySpan<string>)[PhoneDb.FilesDir, PhoneDb.VaultDir])
        {
            var dir = Path.Join(phoneRoot, name);
            if (Directory.Exists(dir))
                total += DirBytes(dir);
        }
        return total + storedBytes > FilesByteCap;
    }
}

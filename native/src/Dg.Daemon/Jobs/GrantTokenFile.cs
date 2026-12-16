using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Files;

namespace Dg.Daemon.Jobs;

/// <summary>The &lt;grantsDir&gt;/&lt;prefix&gt;.token file of credential-grants.ts, written at mode 0600 with an atomic replace.</summary>
public static class GrantTokenFile
{
    public static string PathOf(string grantsDir, string prefix) => Path.Join(grantsDir, $"{prefix}.token");

    public static string Write(string grantsDir, string prefix, Secret token)
    {
        ArgumentNullException.ThrowIfNull(token);
        PrivateFile.EnsureDirectory(grantsDir);
        var path = PathOf(grantsDir, prefix);
        PrivateFile.WriteAtomic(path, Encoding.UTF8.GetBytes(token.Reveal()));
        return path;
    }
}

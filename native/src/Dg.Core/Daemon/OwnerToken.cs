using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;
using Dg.Core.Files;
using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Core.Redact;

namespace Dg.Core.Daemon;

public static class OwnerToken
{
    private const int TokenBytes = 32;

    public static string PathFor(DgPaths paths)
    {
        ArgumentNullException.ThrowIfNull(paths);
        return Path.Combine(paths.DaemonDir, "owner.token");
    }

    public static string Mint()
    {
        var token = Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(TokenBytes));
        SecretRegistry.Default.Note(token);
        return token;
    }

    public static string Ensure(DgPaths paths)
    {
        if (Read(paths) is { } existing)
            return existing;
        PrivateFile.EnsureDirectory(paths.DaemonDir);
        var token = Mint();
        PrivateFile.WriteAtomic(PathFor(paths), Encoding.UTF8.GetBytes(token));
        return token;
    }

    public static string? Read(DgPaths paths)
    {
        var path = PathFor(paths);
        try
        {
            if (!File.Exists(path))
                return null;
            var token = JsWhiteSpace.Trim(Encoding.UTF8.GetString(PrivateFile.ReadAllBytes(path)));
            if (token.Length == 0)
                return null;
            SecretRegistry.Default.Note(token);
            return token;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }
}

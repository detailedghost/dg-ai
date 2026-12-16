using System.Security.Cryptography;
using System.Text;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Credentials;

public static class ApprovalSigner
{
    public const int KeyBytes = 32;

    public static string Domain(string purpose) =>
        purpose switch
        {
            "approval" => "dg-plugin-approval-v1",
            "statcache" => "dg-plugin-statcache-v1",
            _ => throw new ArgumentOutOfRangeException(nameof(purpose), purpose, "unknown approval purpose"),
        };

    public static bool IsKey(string text) => CredentialsFormat.IsMac(text);

    public static string Mac(ReadOnlySpan<byte> key, string purpose, IReadOnlyList<string> fields) =>
        Convert.ToHexStringLower(Digest(key, purpose, fields));

    public static bool Verify(ReadOnlySpan<byte> key, string purpose, IReadOnlyList<string> fields, string claimed)
    {
        ArgumentNullException.ThrowIfNull(claimed);
        if (!CredentialsFormat.IsMac(claimed))
            return false;
        return CryptographicOperations.FixedTimeEquals(Digest(key, purpose, fields), Convert.FromHexString(claimed));
    }

    private static byte[] Digest(ReadOnlySpan<byte> key, string purpose, IReadOnlyList<string> fields)
    {
        ArgumentNullException.ThrowIfNull(fields);
        var builder = new StringBuilder(Domain(purpose));
        foreach (var field in fields)
            builder.Append('\0').Append(field);
        return HMACSHA256.HashData(key, Encoding.UTF8.GetBytes(builder.ToString()));
    }
}

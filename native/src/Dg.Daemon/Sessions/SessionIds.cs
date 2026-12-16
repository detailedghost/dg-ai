using System.Buffers.Text;
using Dg.Core.Credentials;

namespace Dg.Daemon.Sessions;

public static class SessionIds
{
    public static string UuidFrom(ReadOnlySpan<byte> bytes)
    {
        Span<byte> id = stackalloc byte[16];
        bytes[..16].CopyTo(id);
        id[6] = (byte)((id[6] & 0x0f) | 0x40);
        id[8] = (byte)((id[8] & 0x3f) | 0x80);
        var hex = Convert.ToHexStringLower(id);
        return $"{hex[..8]}-{hex[8..12]}-{hex[12..16]}-{hex[16..20]}-{hex[20..]}";
    }

    public static Secret TokenFrom(ReadOnlySpan<byte> bytes) => new(Base64Url.EncodeToString(bytes));

    public static string CodeFrom(ReadOnlySpan<byte> bytes) => Base64Url.EncodeToString(bytes);
}

using System.Security.Cryptography;

namespace Dg.Phone.Direct;

/// <summary>Who this side believes it links with, and under which sid.</summary>
internal sealed record LinkIdentity(string OwnPub, string PeerPub, string Sid);

/// <summary>Ties the TLS pins to both identities. Each side computes it from its own view.</summary>
internal static class LinkBinding
{
    private static ReadOnlySpan<byte> Domain => "dg-direct-link/v1\0"u8;

    /// <summary>The upgrade path that the TLS client sends and the TLS server demands.</summary>
    public static string PathFor(LinkRole role, LinkIdentity identity, string ownFp, string peerFp)
    {
        ArgumentNullException.ThrowIfNull(identity);
        var isClient = role == LinkRole.Client;
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        hash.AppendData(Domain);
        hash.AppendData(Fixed(isClient ? identity.OwnPub : identity.PeerPub));
        hash.AppendData(Fixed(isClient ? identity.PeerPub : identity.OwnPub));
        hash.AppendData(Fixed(isClient ? ownFp : peerFp));
        hash.AppendData(Fixed(isClient ? peerFp : ownFp));
        hash.AppendData(Convert.FromHexString(identity.Sid));
        return $"/{Convert.ToHexStringLower(hash.GetHashAndReset())}";
    }

    private static byte[] Fixed(string hex) =>
        Convert.FromHexString(hex) is { Length: SHA256.HashSizeInBytes } bytes
            ? bytes
            : throw new ArgumentException("not a 32 byte value", nameof(hex));
}

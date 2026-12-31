using System.Net;
using System.Net.Sockets;

namespace Dg.Daemon.Track;

public interface IFeedAddresses
{
    Task<(IPAddress[] Addresses, string? Error)> ResolveAsync(
        string host,
        CancellationToken cancellationToken
    );
}

/// <summary>Resolves a host. The caller applies the private-address check.</summary>
public sealed class DnsFeedAddresses : IFeedAddresses
{
    public async Task<(IPAddress[] Addresses, string? Error)> ResolveAsync(
        string host,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(host);
        if (IPAddress.TryParse(host, out var literal))
            return ([literal], null);
        try
        {
            var addresses = await Dns.GetHostAddressesAsync(host, cancellationToken)
                .ConfigureAwait(false);
            return addresses.Length == 0 ? ([], "does not resolve") : (addresses, null);
        }
        catch (Exception ex) when (ex is SocketException or ArgumentException)
        {
            return ([], ex.Message);
        }
    }
}

public static class FeedAddresses
{
    public static bool IsBlockedHost(string host)
    {
        ArgumentNullException.ThrowIfNull(host);
        return host.Equals("localhost", StringComparison.OrdinalIgnoreCase)
            || host.EndsWith(".localhost", StringComparison.OrdinalIgnoreCase);
    }

    public static bool IsPrivate(IPAddress address)
    {
        ArgumentNullException.ThrowIfNull(address);
        if (address.IsIPv4MappedToIPv6)
            address = address.MapToIPv4();
        if (IPAddress.IsLoopback(address))
            return true;
        if (address.AddressFamily == AddressFamily.InterNetwork)
        {
            var bytes = address.GetAddressBytes();
            return bytes[0] switch
            {
                0 or 10 or 127 => true,
                100 => bytes[1] is >= 64 and <= 127,
                169 => bytes[1] == 254,
                172 => bytes[1] is >= 16 and <= 31,
                192 => bytes[1] == 168,
                >= 224 => true,
                _ => false,
            };
        }
        if (address.AddressFamily == AddressFamily.InterNetworkV6)
        {
            if (
                address.IsIPv6LinkLocal
                || address.IsIPv6SiteLocal
                || address.IsIPv6Multicast
                || address.Equals(IPAddress.IPv6Any)
            )
                return true;
            var bytes = address.GetAddressBytes();
            if ((bytes[0] & 0xFE) == 0xFC)
                return true;
            if (TryEmbeddedIPv4(bytes, out var embedded))
                return IsPrivate(embedded);
            return false;
        }
        return true;
    }

    private static bool TryEmbeddedIPv4(byte[] bytes, out IPAddress address)
    {
        address = IPAddress.None;
        if (
            bytes[0] == 0x00
            && bytes[1] == 0x64
            && bytes[2] == 0xFF
            && bytes[3] == 0x9B
            && bytes[4] == 0
            && bytes[5] == 0
            && bytes[6] == 0
            && bytes[7] == 0
            && bytes[8] == 0
            && bytes[9] == 0
            && bytes[10] == 0
            && bytes[11] == 0
        )
        {
            address = new IPAddress(bytes.AsSpan(12, 4));
            return true;
        }
        if (bytes[0] == 0x20 && bytes[1] == 0x02)
        {
            address = new IPAddress(bytes.AsSpan(2, 4));
            return true;
        }
        return false;
    }
}

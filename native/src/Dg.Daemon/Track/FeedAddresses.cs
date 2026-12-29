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
            return (bytes[0] & 0xFE) == 0xFC;
        }
        return true;
    }
}

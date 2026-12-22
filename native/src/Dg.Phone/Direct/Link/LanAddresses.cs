using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using Dg.Phone.Direct.Offer;

namespace Dg.Phone.Direct.Link;

internal static class LanAddresses
{
    /// <summary>True for the private, shared (overlay) and unique local ranges only.</summary>
    public static bool IsLan(IPAddress address)
    {
        ArgumentNullException.ThrowIfNull(address);
        if (DirectAddress.IsLocalOnly(address))
            return false;
        var bytes = address.GetAddressBytes();
        return address.AddressFamily == AddressFamily.InterNetwork
            ? bytes[0] == 10
                || (bytes[0] == 172 && (bytes[1] & 0xf0) == 16)
                || (bytes[0] == 192 && bytes[1] == 168)
                || (bytes[0] == 100 && (bytes[1] & 0xc0) == 64)
            : (bytes[0] & 0xfe) == 0xfc;
    }

    /// <summary>Interfaces with a gateway come first, because an offer holds only 8 candidates.</summary>
    public static IReadOnlyList<IPAddress> OfThisMachine()
    {
        List<IPAddress> routed = [];
        List<IPAddress> others = [];
        foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (
                nic.OperationalStatus == OperationalStatus.Down
                || nic.NetworkInterfaceType == NetworkInterfaceType.Loopback
            )
                continue;
            var properties = nic.GetIPProperties();
            var target = properties.GatewayAddresses.Count > 0 ? routed : others;
            foreach (var unicast in properties.UnicastAddresses)
                target.Add(unicast.Address);
        }
        return Pick([.. routed, .. others]);
    }

    internal static IReadOnlyList<IPAddress> Pick(IReadOnlyList<IPAddress> addresses)
    {
        List<IPAddress> kept = [];
        foreach (var address in addresses)
        {
            if (kept.Count == DirectBodyCodec.MaxCandidates)
                break;
            if (IsLan(address) && !kept.Contains(address))
                kept.Add(address);
        }
        return kept;
    }
}

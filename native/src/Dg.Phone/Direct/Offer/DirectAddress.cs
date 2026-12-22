using System.Net;
using System.Net.Sockets;

namespace Dg.Phone.Direct.Offer;

internal static class DirectAddress
{
    public static bool TryParse(string? text, out IPEndPoint endpoint)
    {
        endpoint = null!;
        if (text is null || text.Length is 0 or > DirectBodyCodec.MaxAddressLength)
            return false;
        var split = text.LastIndexOf(':');
        if (split <= 0 || split == text.Length - 1)
            return false;
        var host = text.AsSpan(0, split);
        var bracketed = host[0] == '[';
        if (bracketed != (host[^1] == ']'))
            return false;
        if (bracketed)
            host = host[1..^1];
        if (host.IndexOf('%') >= 0 || !IPAddress.TryParse(host, out var address))
            return false;
        if (bracketed != (address.AddressFamily == AddressFamily.InterNetworkV6))
            return false;
        if (!TryPort(text.AsSpan(split + 1), out var port) || IsLocalOnly(address))
            return false;
        endpoint = new IPEndPoint(address, port);
        return true;
    }

    public static string Format(IPEndPoint endpoint) =>
        endpoint.AddressFamily == AddressFamily.InterNetworkV6
            ? $"[{endpoint.Address}]:{endpoint.Port}"
            : $"{endpoint.Address}:{endpoint.Port}";

    public static bool IsLocalOnly(IPAddress address)
    {
        if (address.IsIPv4MappedToIPv6)
            address = address.MapToIPv4();
        if (IPAddress.IsLoopback(address))
            return true;
        var bytes = address.GetAddressBytes();
        return address.AddressFamily == AddressFamily.InterNetwork
            ? bytes[0] is 0 or >= 224 || (bytes[0] == 169 && bytes[1] == 254)
            : address.Equals(IPAddress.IPv6Any)
                || bytes[0] == 0xff
                || (bytes[0] == 0xfe && (bytes[1] & 0xc0) == 0x80);
    }

    private static bool TryPort(ReadOnlySpan<char> text, out int port)
    {
        port = 0;
        if (text.Length is 0 or > 5)
            return false;
        foreach (var c in text)
        {
            if (c is < '0' or > '9')
                return false;
        }
        return int.TryParse(text, out port) && port is >= 1 and <= 65535;
    }
}

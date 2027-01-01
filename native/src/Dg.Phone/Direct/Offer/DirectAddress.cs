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
        if (host.IndexOfAny('%', '[', ']') >= 0 || !HasStrictDottedPart(host) || !IPAddress.TryParse(host, out var address))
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
            : IsLocalOnlyV6(bytes);
    }

    private static bool IsLocalOnlyV6(ReadOnlySpan<byte> bytes) =>
        bytes[..12].IndexOfAnyExcept((byte)0) < 0
        || (bytes[..8].IndexOfAnyExcept((byte)0) < 0 && bytes[8] == 0xff && bytes[9] == 0xff && bytes[10] == 0 && bytes[11] == 0)
        || (bytes[..4].SequenceEqual(NatSixtyFour) && bytes[4..12].IndexOfAnyExcept((byte)0) < 0)
        || bytes[..6].SequenceEqual(NatSixtyFourLocal)
        || (bytes[0] == 0x20 && bytes[1] == 0x02)
        || bytes[0] == 0xff
        || (bytes[0] == 0xfe && (bytes[1] & 0x80) != 0);

    private static ReadOnlySpan<byte> NatSixtyFour => [0x00, 0x64, 0xff, 0x9b];

    private static ReadOnlySpan<byte> NatSixtyFourLocal => [0x00, 0x64, 0xff, 0x9b, 0x00, 0x01];

    private static bool HasStrictDottedPart(ReadOnlySpan<char> host)
    {
        if (host.IndexOf('.') < 0)
            return host.IndexOf(':') >= 0;
        var dotted = host[(host.LastIndexOf(':') + 1)..];
        var parts = 0;
        foreach (var range in dotted.Split('.'))
        {
            var part = dotted[range];
            if (++parts > 4 || part.Length is 0 or > 3 || (part.Length > 1 && part[0] == '0'))
                return false;
            foreach (var c in part)
            {
                if (c is < '0' or > '9')
                    return false;
            }
            if (int.Parse(part) > 255)
                return false;
        }
        return parts == 4;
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

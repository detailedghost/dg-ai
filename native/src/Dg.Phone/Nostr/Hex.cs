using System.Buffers;

namespace Dg.Phone.Nostr;

internal static class Hex
{
    public static bool TryDecode(string hex, Span<byte> destination) =>
        Convert.FromHexString(hex, destination, out var consumed, out var written)
            == OperationStatus.Done
        && consumed == hex.Length
        && written == destination.Length;
}

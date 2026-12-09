using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using Dg.Phone.Receive;
using Dg.Phone.Store;

namespace Dg.Phone.Files;

public readonly record struct OpenedImage(byte[]? Plain, string? Type, string? Failure)
{
    public bool Ok => Plain is not null;
}

public static class ImageCodec
{
    public const int MaxImageBytes = 5 * 1024 * 1024;
    public const double MaxImagePixels = 40_000_000;
    public const int GcmTagBytes = 16;
    public const string Png = "image/png";
    public const string Jpeg = "image/jpeg";
    public const string Webp = "image/webp";

    private const int GcmKeyBytes = 32;
    private const int StandardNonceBytes = 12;
    private const int WideNonceBytes = 16;

    private static ReadOnlySpan<byte> PngSignature => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

    public static string? Sniff(ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length >= 8 && bytes[..8].SequenceEqual(PngSignature))
            return Png;
        if (bytes.Length >= 3 && bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff)
            return Jpeg;
        if (bytes.Length >= 12 && bytes[..4].SequenceEqual("RIFF"u8) && bytes[8..12].SequenceEqual("WEBP"u8))
            return Webp;
        return null;
    }

    public static double? Pixels(ReadOnlySpan<byte> bytes, string type) =>
        type switch
        {
            Png => PngPixels(bytes),
            Jpeg => JpegPixels(bytes),
            Webp => WebpPixels(bytes),
            _ => null,
        };

    public static string? FileName(string sha256, string type) => ImageFiles.NameFor(sha256, type);

    public static OpenedImage Open(ReadOnlySpan<byte> cipher, ImageOffer offer)
    {
        ArgumentNullException.ThrowIfNull(offer);
        if (cipher.Length != offer.Size || Hex(SHA256.HashData(cipher)) != offer.X)
            return Fail("hash mismatch");
        var plain = Decrypt(cipher, offer);
        if (plain is null)
            return Fail("decrypt failed");
        if (Hex(SHA256.HashData(plain)) != offer.Ox)
            return Fail("hash mismatch");
        if (Sniff(plain) is not { } type)
            return Fail("not an image");
        if (Pixels(plain, type) is not { } pixels)
            return Fail("not an image");
        return pixels > MaxImagePixels ? Fail("too large") : new OpenedImage(plain, type, null);
    }

    private static OpenedImage Fail(string reason) => new(null, null, reason);

    private static string Hex(ReadOnlySpan<byte> bytes) => Convert.ToHexStringLower(bytes);

    private static byte[]? Decrypt(ReadOnlySpan<byte> cipher, ImageOffer offer)
    {
        if (cipher.Length < GcmTagBytes)
            return null;
        var key = Convert.FromHexString(offer.Key);
        var nonce = Convert.FromHexString(offer.Nonce);
        var body = cipher[..^GcmTagBytes];
        var tag = cipher[^GcmTagBytes..];
        if (key.Length != GcmKeyBytes)
            return null;
        var plain = new byte[body.Length];
        try
        {
            switch (nonce.Length)
            {
                case StandardNonceBytes:
                    using (var gcm = new AesGcm(key, GcmTagBytes))
                        gcm.Decrypt(nonce, body, tag, plain);
                    return plain;
                case WideNonceBytes:
                    return WideNonceGcm.TryDecrypt(key, nonce, body, tag, plain) ? plain : null;
                default:
                    return null;
            }
        }
        catch (CryptographicException)
        {
            return null;
        }
    }

    private static double? PngPixels(ReadOnlySpan<byte> bytes) =>
        bytes.Length >= 24 && bytes[12..16].SequenceEqual("IHDR"u8)
            ? (double)BinaryPrimitives.ReadUInt32BigEndian(bytes[16..])
                * BinaryPrimitives.ReadUInt32BigEndian(bytes[20..])
            : null;

    private static double? JpegPixels(ReadOnlySpan<byte> bytes)
    {
        for (var at = 2; at + 4 <= bytes.Length; )
        {
            if (bytes[at] != 0xff)
                return null;
            var marker = bytes[at + 1];
            if (marker == 0xff)
            {
                at += 1;
                continue;
            }
            if (marker == 0x01 || marker is >= 0xd0 and <= 0xd9)
            {
                at += 2;
                continue;
            }
            if (marker == 0xda)
                return null;
            var isFrame = marker is >= 0xc0 and <= 0xcf and not (0xc4 or 0xc8 or 0xcc);
            if (isFrame)
                return at + 9 <= bytes.Length
                    ? (double)BinaryPrimitives.ReadUInt16BigEndian(bytes[(at + 5)..])
                        * BinaryPrimitives.ReadUInt16BigEndian(bytes[(at + 7)..])
                    : null;
            at += 2 + BinaryPrimitives.ReadUInt16BigEndian(bytes[(at + 2)..]);
        }
        return null;
    }

    private static double? WebpPixels(ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length < 20)
            return null;
        var fourcc = bytes[12..16];
        if (fourcc.SequenceEqual("VP8X"u8) && bytes.Length >= 30)
            return (1d + Le24(bytes[24..])) * (1d + Le24(bytes[27..]));
        if (fourcc.SequenceEqual("VP8L"u8) && bytes.Length >= 25 && bytes[20] == 0x2f)
        {
            var bits = BinaryPrimitives.ReadUInt32LittleEndian(bytes[21..]);
            return (double)((bits & 0x3fff) + 1) * (((bits >> 14) & 0x3fff) + 1);
        }
        if (
            fourcc.SequenceEqual("VP8 "u8)
            && bytes.Length >= 30
            && bytes[23] == 0x9d
            && bytes[24] == 0x01
            && bytes[25] == 0x2a
        )
            return (double)(BinaryPrimitives.ReadUInt16LittleEndian(bytes[26..]) & 0x3fff)
                * (BinaryPrimitives.ReadUInt16LittleEndian(bytes[28..]) & 0x3fff);
        return null;
    }

    private static uint Le24(ReadOnlySpan<byte> bytes) =>
        (uint)(bytes[0] | (bytes[1] << 8) | (bytes[2] << 16));
}

using System.Buffers.Binary;
using System.Security.Cryptography;

namespace Dg.Phone.Files;

internal static class WideNonceGcm
{
    private const int Block = 16;
    private const ulong Reduction = 0xE100000000000000UL;

    public static bool TryDecrypt(
        ReadOnlySpan<byte> key,
        ReadOnlySpan<byte> nonce,
        ReadOnlySpan<byte> cipher,
        ReadOnlySpan<byte> tag,
        Span<byte> plain
    )
    {
        using var aes = Aes.Create();
        aes.Key = key.ToArray();
        Span<byte> hashKey = stackalloc byte[Block];
        aes.EncryptEcb(new byte[Block], hashKey, PaddingMode.None);
        Span<byte> counter = stackalloc byte[Block];
        InitialCounter(hashKey, nonce, counter);
        Span<byte> expected = stackalloc byte[Block];
        Authenticate(hashKey, cipher, expected);
        Span<byte> mask = stackalloc byte[Block];
        aes.EncryptEcb(counter, mask, PaddingMode.None);
        for (var i = 0; i < Block; i++)
            expected[i] ^= mask[i];
        if (!CryptographicOperations.FixedTimeEquals(expected, tag))
            return false;
        Span<byte> stream = stackalloc byte[Block];
        for (var offset = 0; offset < cipher.Length; offset += Block)
        {
            Increment(counter);
            aes.EncryptEcb(counter, stream, PaddingMode.None);
            var take = Math.Min(Block, cipher.Length - offset);
            for (var i = 0; i < take; i++)
                plain[offset + i] = (byte)(cipher[offset + i] ^ stream[i]);
        }
        return true;
    }

    private static void InitialCounter(
        ReadOnlySpan<byte> hashKey,
        ReadOnlySpan<byte> nonce,
        Span<byte> counter
    )
    {
        var state = default(State);
        Absorb(hashKey, ref state, nonce);
        Span<byte> lengths = stackalloc byte[Block];
        BinaryPrimitives.WriteUInt64BigEndian(lengths[8..], (ulong)nonce.Length * 8);
        Absorb(hashKey, ref state, lengths);
        state.Write(counter);
    }

    private static void Authenticate(
        ReadOnlySpan<byte> hashKey,
        ReadOnlySpan<byte> cipher,
        Span<byte> result
    )
    {
        var state = default(State);
        Absorb(hashKey, ref state, cipher);
        Span<byte> lengths = stackalloc byte[Block];
        BinaryPrimitives.WriteUInt64BigEndian(lengths[8..], (ulong)cipher.Length * 8);
        Absorb(hashKey, ref state, lengths);
        state.Write(result);
    }

    private static void Absorb(ReadOnlySpan<byte> hashKey, ref State state, ReadOnlySpan<byte> data)
    {
        var hh = BinaryPrimitives.ReadUInt64BigEndian(hashKey);
        var hl = BinaryPrimitives.ReadUInt64BigEndian(hashKey[8..]);
        Span<byte> block = stackalloc byte[Block];
        for (var offset = 0; offset < data.Length; offset += Block)
        {
            block.Clear();
            data.Slice(offset, Math.Min(Block, data.Length - offset)).CopyTo(block);
            state.High ^= BinaryPrimitives.ReadUInt64BigEndian(block);
            state.Low ^= BinaryPrimitives.ReadUInt64BigEndian(block[8..]);
            Multiply(ref state, hh, hl);
        }
    }

    private static void Multiply(ref State state, ulong hh, ulong hl)
    {
        ulong zh = 0,
            zl = 0,
            vh = hh,
            vl = hl;
        for (var i = 0; i < 128; i++)
        {
            var bit = i < 64 ? (state.High >> (63 - i)) & 1 : (state.Low >> (127 - i)) & 1;
            if (bit == 1)
            {
                zh ^= vh;
                zl ^= vl;
            }
            var carry = vl & 1;
            vl = (vl >> 1) | (vh << 63);
            vh >>= 1;
            if (carry == 1)
                vh ^= Reduction;
        }
        state.High = zh;
        state.Low = zl;
    }

    private static void Increment(Span<byte> counter)
    {
        var value = BinaryPrimitives.ReadUInt32BigEndian(counter[12..]);
        BinaryPrimitives.WriteUInt32BigEndian(counter[12..], value + 1);
    }

    private struct State
    {
        public ulong High;
        public ulong Low;

        public readonly void Write(Span<byte> destination)
        {
            BinaryPrimitives.WriteUInt64BigEndian(destination, High);
            BinaryPrimitives.WriteUInt64BigEndian(destination[8..], Low);
        }
    }
}

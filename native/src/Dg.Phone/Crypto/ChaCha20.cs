using System.Buffers.Binary;
using System.Numerics;

namespace Dg.Phone.Crypto;

public static class ChaCha20
{
    public const int KeySize = 32;
    public const int NonceSize = 12;
    private const int BlockSize = 64;

    public static void Xor(
        ReadOnlySpan<byte> key,
        ReadOnlySpan<byte> nonce,
        uint counter,
        ReadOnlySpan<byte> input,
        Span<byte> output
    )
    {
        if (key.Length != KeySize)
            throw new ArgumentException("key must be 32 bytes", nameof(key));
        if (nonce.Length != NonceSize)
            throw new ArgumentException("nonce must be 12 bytes", nameof(nonce));
        if (output.Length < input.Length)
            throw new ArgumentException("output is shorter than input", nameof(output));

        Span<uint> state = stackalloc uint[16];
        state[0] = 0x61707865;
        state[1] = 0x3320646e;
        state[2] = 0x79622d32;
        state[3] = 0x6b206574;
        for (var i = 0; i < 8; i++)
            state[4 + i] = BinaryPrimitives.ReadUInt32LittleEndian(key[(i * 4)..]);
        state[12] = counter;
        for (var i = 0; i < 3; i++)
            state[13 + i] = BinaryPrimitives.ReadUInt32LittleEndian(nonce[(i * 4)..]);

        Span<uint> working = stackalloc uint[16];
        Span<byte> block = stackalloc byte[BlockSize];
        var offset = 0;
        while (offset < input.Length)
        {
            state.CopyTo(working);
            for (var round = 0; round < 10; round++)
            {
                QuarterRound(working, 0, 4, 8, 12);
                QuarterRound(working, 1, 5, 9, 13);
                QuarterRound(working, 2, 6, 10, 14);
                QuarterRound(working, 3, 7, 11, 15);
                QuarterRound(working, 0, 5, 10, 15);
                QuarterRound(working, 1, 6, 11, 12);
                QuarterRound(working, 2, 7, 8, 13);
                QuarterRound(working, 3, 4, 9, 14);
            }
            for (var i = 0; i < 16; i++)
                BinaryPrimitives.WriteUInt32LittleEndian(block[(i * 4)..], working[i] + state[i]);

            var count = Math.Min(BlockSize, input.Length - offset);
            for (var i = 0; i < count; i++)
                output[offset + i] = (byte)(input[offset + i] ^ block[i]);
            offset += count;
            state[12]++;
        }
        block.Clear();
        working.Clear();
        state.Clear();
    }

    private static void QuarterRound(Span<uint> s, int a, int b, int c, int d)
    {
        s[a] += s[b];
        s[d] = BitOperations.RotateLeft(s[d] ^ s[a], 16);
        s[c] += s[d];
        s[b] = BitOperations.RotateLeft(s[b] ^ s[c], 12);
        s[a] += s[b];
        s[d] = BitOperations.RotateLeft(s[d] ^ s[a], 8);
        s[c] += s[d];
        s[b] = BitOperations.RotateLeft(s[b] ^ s[c], 7);
    }
}

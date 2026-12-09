using System.Buffers.Binary;
using System.Security.Cryptography;
using NBitcoin.Secp256k1;

namespace Dg.Phone.Nostr;

internal readonly record struct WrapSeeds(
    byte[] WrapSecret,
    byte[] SealNonce,
    byte[] SealAux,
    byte[] WrapNonce,
    byte[] WrapAux,
    long RumorAt,
    long SealAt,
    long WrapAt
)
{
    private const double BackdateSeconds = 172_800;
    private const double DrawRange = 4_294_967_296;

    public static WrapSeeds Create(TimeProvider time, bool ephemeral)
    {
        var milliseconds = time.GetUtcNow().ToUnixTimeMilliseconds();
        var rumorAt = (milliseconds + 500) / 1000;
        return new WrapSeeds(
            NewSecret(),
            RandomBytes(),
            RandomBytes(),
            RandomBytes(),
            RandomBytes(),
            rumorAt,
            Backdate(rumorAt, RandomDraw()),
            ephemeral ? milliseconds / 1000 : Backdate(rumorAt, RandomDraw())
        );
    }

    public static long Backdate(long at, uint draw) =>
        at - (long)Math.Ceiling((draw / DrawRange * BackdateSeconds) - 0.5);

    private static uint RandomDraw()
    {
        Span<byte> bytes = stackalloc byte[sizeof(uint)];
        RandomNumberGenerator.Fill(bytes);
        return BinaryPrimitives.ReadUInt32LittleEndian(bytes);
    }

    private static byte[] RandomBytes() => RandomNumberGenerator.GetBytes(32);

    private static byte[] NewSecret()
    {
        while (true)
        {
            var secret = RandomBytes();
            if (!ECPrivKey.TryCreate(secret, out var key))
                continue;
            key.Dispose();
            return secret;
        }
    }
}

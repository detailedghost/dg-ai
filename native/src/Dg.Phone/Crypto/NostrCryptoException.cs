namespace Dg.Phone.Crypto;

public sealed class NostrCryptoException(string reason) : Exception(reason)
{
    public const string InvalidMac = "invalid MAC";
    public const string UnknownVersion = "unknown version";
    public const string InvalidPadding = "invalid padding";
    public const string InvalidPayloadLength = "invalid payload length";
    public const string InvalidBase64 = "invalid base64";
    public const string InvalidPlaintextSize = "invalid plaintext size";
    public const string InvalidKey = "invalid key";
    public const string InvalidSignature = "invalid signature";
    public const string InvalidBech32 = "invalid bech32";
}

namespace Dg.Daemon.Crypto;

public sealed record Envelope(byte[] Ciphertext, byte[] Nonce, byte[] Tag);

public sealed class EnvelopeException(string message) : Exception(message);

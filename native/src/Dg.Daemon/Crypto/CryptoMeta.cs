namespace Dg.Daemon.Crypto;

public sealed record CryptoMeta(int FormatVersion, string KeyId, string KeySource, byte[] WrappedDataKey);

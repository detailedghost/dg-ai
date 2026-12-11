using Dg.Daemon.Crypto;

namespace Dg.Daemon.Store;

public sealed partial class DaemonDb
{
    internal CryptoMeta? ReadCryptoMeta()
    {
        using var command = Command("SELECT format_version, key_id, key_source, wrapped_data_key FROM crypto_meta WHERE id = 1");
        using var reader = command.ExecuteReader();
        return reader.Read() ? new CryptoMeta((int)reader.GetInt64(0), reader.GetString(1), reader.GetString(2), Blob(reader, 3)) : null;
    }

    internal bool TryInsertCryptoMeta(CryptoMeta meta) =>
        Run(
            "INSERT INTO crypto_meta (id, format_version, key_id, key_source, wrapped_data_key) VALUES (1, $format, $keyId, $source, $wrapped) ON CONFLICT(id) DO NOTHING",
            ("$format", meta.FormatVersion),
            ("$keyId", meta.KeyId),
            ("$source", meta.KeySource),
            ("$wrapped", meta.WrappedDataKey)
        ) == 1;
}

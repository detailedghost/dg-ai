using Dg.Daemon.Crypto;

namespace Dg.Daemon.Store;

public sealed record InboxProfileRow(string Name, string Provider);

public sealed partial class DaemonDb
{
    internal void SetInboxProfile(string name, string provider, Envelope profile) =>
        Run(
            """
            INSERT INTO inbox_profiles (name, provider, profile_ciphertext, profile_iv, profile_tag)
            VALUES ($name, $provider, $ciphertext, $iv, $tag)
            ON CONFLICT(name) DO UPDATE SET
                provider = excluded.provider,
                profile_ciphertext = excluded.profile_ciphertext,
                profile_iv = excluded.profile_iv,
                profile_tag = excluded.profile_tag
            """,
            ("$name", name),
            ("$provider", provider),
            ("$ciphertext", profile.Ciphertext),
            ("$iv", profile.Nonce),
            ("$tag", profile.Tag)
        );

    internal Envelope? ReadInboxProfile(string name)
    {
        using var command = Command("SELECT profile_ciphertext, profile_iv, profile_tag FROM inbox_profiles WHERE name = $name", ("$name", name));
        using var reader = command.ExecuteReader();
        return reader.Read() ? new Envelope(Blob(reader, 0), Blob(reader, 1), Blob(reader, 2)) : null;
    }

    internal List<InboxProfileRow> ListInboxProfiles()
    {
        using var command = Command("SELECT name, provider FROM inbox_profiles ORDER BY name");
        using var reader = command.ExecuteReader();
        List<InboxProfileRow> rows = [];
        while (reader.Read())
            rows.Add(new InboxProfileRow(reader.GetString(0), reader.GetString(1)));
        return rows;
    }

    internal void SetInboxAuthCache(string name, string provider, Envelope cache) =>
        Run(
            """
            INSERT INTO inbox_auth_caches (name, provider, cache_ciphertext, cache_iv, cache_tag)
            VALUES ($name, $provider, $ciphertext, $iv, $tag)
            ON CONFLICT(name, provider) DO UPDATE SET
                cache_ciphertext = excluded.cache_ciphertext,
                cache_iv = excluded.cache_iv,
                cache_tag = excluded.cache_tag
            """,
            ("$name", name),
            ("$provider", provider),
            ("$ciphertext", cache.Ciphertext),
            ("$iv", cache.Nonce),
            ("$tag", cache.Tag)
        );

    internal Envelope? ReadInboxAuthCache(string name, string provider)
    {
        using var command = Command(
            "SELECT cache_ciphertext, cache_iv, cache_tag FROM inbox_auth_caches WHERE name = $name AND provider = $provider",
            ("$name", name),
            ("$provider", provider)
        );
        using var reader = command.ExecuteReader();
        return reader.Read() ? new Envelope(Blob(reader, 0), Blob(reader, 1), Blob(reader, 2)) : null;
    }
}

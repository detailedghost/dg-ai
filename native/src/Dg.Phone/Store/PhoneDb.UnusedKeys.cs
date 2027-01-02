using System.Runtime.CompilerServices;

namespace Dg.Phone.Store;

public sealed class UnusedKey(string id, long since)
{
    public string Id => id;

    public long Since => since;
}

internal readonly record struct RetiringKey(string Id, string Pub);

public sealed partial class PhoneDb
{
    /// <summary>How long a key that nothing uses stays: the life of a message on a relay, and the time a sender can backdate it.</summary>
    public const long UnusedKeySeconds = MessageTtlSeconds + LookbackSeconds;

    /// <summary>How long an unused key stays at most, also when a paired machine did not answer a roster offer.</summary>
    public const long UnusedKeyLimitSeconds = 30 * 24 * 60 * 60;

    private const string UnusedKeyPrefix = "key_unused_since:";
    private const string RetiringKeyPrefix = "key_retiring:";
    private const string UnusedKeys = """
        id GLOB 'agent-*' AND id IS NOT $number
        AND id NOT IN (SELECT key_id FROM identities)
        AND id NOT IN (SELECT key_id FROM contacts)
        AND id NOT IN (SELECT key_id FROM threads)
        AND id NOT IN (SELECT key_id FROM invites)
        AND id NOT IN (SELECT key_id FROM outbox)
        AND id NOT IN (SELECT key_id FROM image_fetches)
        """;

    /// <summary>Notes the time each agent key became unused, and returns these times.</summary>
    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<UnusedKey> NoteUnusedKeys()
    {
        var unused = Strings($"SELECT id FROM keys WHERE {UnusedKeys}", ("$number", PhoneStore.NumberKeyId(this)));
        var noted = Strings("SELECT substr(key, length($prefix) + 1) FROM settings WHERE key GLOB $prefix || '*'", ("$prefix", UnusedKeyPrefix));
        foreach (var id in noted)
        {
            if (!unused.Contains(id))
                DeleteJson(UnusedKeyPrefix + id);
        }
        List<UnusedKey> keys = [];
        foreach (var id in unused)
        {
            SetOnce(UnusedKeyPrefix + id, SettingsJson.Number(Now));
            keys.Add(new UnusedKey(id, SettingsJson.ReadLong(GetJson(UnusedKeyPrefix + id)) ?? Now));
        }
        return keys;
    }

    /// <summary>False when something uses the key again. A key from the store leaves its public key, so a later call can delete the stored secret or take it back.</summary>
    [MethodImpl(MethodImplOptions.Synchronized)]
    internal bool RemoveUnusedKey(string id, string? storedPub) =>
        Transaction(() =>
        {
            if (Run($"DELETE FROM keys WHERE id = $id AND {UnusedKeys}", ("$id", id), ("$number", PhoneStore.NumberKeyId(this))) == 0)
                return false;
            if (storedPub is null)
            {
                SetJson(PhoneStore.KeyCheckpointPendingSetting, SettingsJson.Quote(Guid.NewGuid().ToString("N")));
                return true;
            }
            PhoneStore.SaveUnfinishedKey(this, id, storedPub);
            SetJson(RetiringKeyPrefix + id, SettingsJson.Quote(storedPub));
            return true;
        });

    /// <summary>The stored keys whose row is gone and whose credential delete did not finish.</summary>
    [MethodImpl(MethodImplOptions.Synchronized)]
    internal List<RetiringKey> RetiringKeys()
    {
        List<RetiringKey> keys = [];
        foreach (var id in Strings("SELECT substr(key, length($prefix) + 1) FROM settings WHERE key GLOB $prefix || '*'", ("$prefix", RetiringKeyPrefix)))
            keys.Add(new RetiringKey(id, SettingsJson.ReadString(GetJson(RetiringKeyPrefix + id)) ?? ""));
        return keys;
    }

    internal void ForgetRetiringKey(string id) => DeleteJson(RetiringKeyPrefix + id);

    private List<string> Strings(string sql, params ReadOnlySpan<(string Name, object? Value)> args)
    {
        using var command = Command(sql, args);
        using var reader = command.ExecuteReader();
        List<string> values = [];
        while (reader.Read())
            values.Add(reader.GetString(0));
        return values;
    }
}

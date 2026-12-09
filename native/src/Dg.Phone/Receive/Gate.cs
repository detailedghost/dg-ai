using Dg.Phone.Store;

namespace Dg.Phone.Receive;

public sealed record GateContact(string Npub, string Handle, string KeyId);

public sealed record GateInvite(
    string Secret,
    long ExpiresAt,
    string? Name,
    IReadOnlyList<string> Relays
);

public sealed record Gate(
    IReadOnlyDictionary<string, GateContact> Contacts,
    string NumberSecret,
    IReadOnlyList<GateInvite> Invites
)
{
    public static Gate From(PhoneDb db)
    {
        ArgumentNullException.ThrowIfNull(db);
        Dictionary<string, GateContact> contacts = new(StringComparer.Ordinal);
        foreach (var row in db.ListContacts())
            contacts[PhoneStore.PubkeyHex(row.Npub)] = new GateContact(
                row.Npub,
                row.Handle,
                row.KeyId
            );
        var invites = PhoneStore.LiveInvites(db);
        List<GateInvite> live = new(invites.Count);
        foreach (var invite in invites)
            live.Add(new GateInvite(invite.Secret, invite.ExpiresAt, invite.Name, invite.Relays));
        return new Gate(contacts, PhoneStore.ReadNumber(db)?.Secret ?? "", live);
    }

    public Gate WithContact(string pub, GateContact contact, GateInvite? consumed = null)
    {
        Dictionary<string, GateContact> contacts = new(Contacts, StringComparer.Ordinal)
        {
            [pub] = contact,
        };
        if (consumed is null)
            return this with { Contacts = contacts };
        List<GateInvite> remaining = new(Invites.Count);
        foreach (var invite in Invites)
        {
            if (!string.Equals(invite.Secret, consumed.Secret, StringComparison.Ordinal))
                remaining.Add(invite);
        }
        return this with { Contacts = contacts, Invites = remaining };
    }
}

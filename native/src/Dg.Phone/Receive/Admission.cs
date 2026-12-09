using System.Security.Cryptography;
using System.Text;
using Dg.Phone.Nostr;
using Dg.Phone.Store;

namespace Dg.Phone.Receive;

public readonly record struct AdmissionDecision(
    Admitted? Admitted,
    DropReason? Drop,
    string PubkeyPrefix
)
{
    public bool Ok => Admitted is not null;

    public bool Retry => Drop == DropReason.NoMatch;
}

public static class Admission
{
    public const string UnknownCallerHandle = "dg";

    public static AdmissionDecision Decide(
        NostrEvent wrap,
        NostrEvent rumor,
        string keyId,
        Gate gate,
        long now
    )
    {
        ArgumentNullException.ThrowIfNull(wrap);
        ArgumentNullException.ThrowIfNull(rumor);
        ArgumentNullException.ThrowIfNull(gate);
        var prefix = DropReasons.ShortPubkey(rumor.Pubkey);
        if (rumor.CreatedAt < now - PhoneDb.MessageTtlSeconds)
            return Refused(DropReason.TooOld, prefix);
        if (rumor.CreatedAt > now + ThreadRules.FutureSkewSeconds)
            return Refused(DropReason.AheadOfClock, prefix);
        var npub = NpubCodec.FromHex(rumor.Pubkey);
        var body = RumorBody.Of(rumor.Kind, rumor.Content, rumor.Tags);
        var message = new Message(wrap.Id!, rumor.CreatedAt, npub, body.Text)
        {
            Image = body.Offer is null ? null : new ImageAdmission(body.Offer, keyId),
            Phi = body.Phi,
            Ext = body.Ext,
            FromExt = body.FromExt,
        };
        var isChat = rumor.Kind == NostrKinds.Chat;
        if (gate.Contacts.TryGetValue(rumor.Pubkey, out var existing))
        {
            return isChat && HoldsSecret(rumor, gate.NumberSecret)
                ? Accepted(
                    new Admitted(message, gate) { Reaccept = new Reaccept(existing.Npub, keyId) }
                )
                : Accepted(new Admitted(message, gate));
        }
        if (!isChat)
            return Refused(DropReason.NoMatch, prefix);
        if (HoldsSecret(rumor, gate.NumberSecret))
        {
            var handle = SelfNameOf(rumor) ?? UnknownCallerHandle;
            return Accepted(
                new Admitted(
                    message with
                    {
                        Call = true,
                    },
                    gate.WithContact(rumor.Pubkey, new GateContact(npub, handle, keyId))
                )
                {
                    NewContact = new NewContact(
                        rumor.Pubkey,
                        npub,
                        keyId,
                        AdmissionVia.Number,
                        handle
                    )
                    {
                        NumberSecret = gate.NumberSecret,
                    },
                }
            );
        }
        foreach (var invite in gate.Invites)
        {
            if (invite.ExpiresAt <= now || !HoldsSecret(rumor, invite.Secret))
                continue;
            var handle = invite.Name ?? SelfNameOf(rumor) ?? UnknownCallerHandle;
            return Accepted(
                new Admitted(
                    message with
                    {
                        Call = true,
                    },
                    gate.WithContact(rumor.Pubkey, new GateContact(npub, handle, keyId), invite)
                )
                {
                    NewContact = new NewContact(
                        rumor.Pubkey,
                        npub,
                        keyId,
                        AdmissionVia.Invite,
                        handle
                    )
                    {
                        InviteSecret = invite.Secret,
                        Relays = invite.Relays,
                    },
                }
            );
        }
        return Refused(DropReason.NoMatch, prefix);
    }

    private static AdmissionDecision Accepted(Admitted admitted) => new(admitted, null, "");

    private static AdmissionDecision Refused(DropReason reason, string prefix) =>
        new(null, reason, prefix);

    private static bool HoldsSecret(NostrEvent rumor, string secret)
    {
        if (secret.Length == 0)
            return false;
        var expected = Encoding.UTF8.GetBytes(secret);
        foreach (var tag in rumor.Tags)
        {
            if (tag.Count < 2 || tag[0] != NostrTags.Call)
                continue;
            var given = Encoding.UTF8.GetBytes(tag[1]);
            if (
                given.Length == expected.Length
                && CryptographicOperations.FixedTimeEquals(given, expected)
            )
                return true;
        }
        return false;
    }

    private static string? SelfNameOf(NostrEvent rumor)
    {
        foreach (var tag in rumor.Tags)
        {
            if (tag.Count > 0 && tag[0] == NostrTags.SelfName)
                return tag.Count > 1 && tag[1].Length > 0 ? tag[1] : null;
        }
        return null;
    }
}

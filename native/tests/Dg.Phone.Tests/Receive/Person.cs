using System.Security.Cryptography;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;

namespace Dg.Phone.Tests.Receive;

internal sealed record Person(byte[] Secret, string Pub, string Npub)
{
    public static Person New()
    {
        while (true)
        {
            var secret = RandomNumberGenerator.GetBytes(32);
            try
            {
                return Of(secret);
            }
            catch (NostrCryptoException) { }
        }
    }

    public static Person Of(byte[] secret)
    {
        var pub = Schnorr.GetPublicKey(secret);
        return new Person(secret, Convert.ToHexStringLower(pub), Nip19.EncodeNpub(pub));
    }

    public KeyEntry Key(string id = "default") => new(id, Pub, Secret);
}

internal static class Wraps
{
    public static NostrEvent Build(
        Person from,
        string toPub,
        int kind,
        string content,
        IReadOnlyList<IReadOnlyList<string>> tags,
        long rumorAt,
        bool ephemeral = false,
        long? wrapAt = null
    )
    {
        var seeds = WrapSeeds.Create(TimeProvider.System, ephemeral) with
        {
            RumorAt = rumorAt,
            SealAt = rumorAt - 10,
            WrapAt = wrapAt ?? (ephemeral ? rumorAt : rumorAt - 20),
        };
        return GiftWrapper.Build(
            new RumorDraft(kind, content, tags),
            from.Secret,
            toPub,
            ephemeral,
            seeds
        );
    }

    public static NostrEvent Chat(
        Person from,
        string toPub,
        string content,
        long rumorAt,
        params string[][] tags
    ) => Build(from, toPub, NostrKinds.Chat, content, tags, rumorAt);

    public static NostrEvent Ring(
        Person from,
        string toPub,
        string content,
        long rumorAt,
        string secret,
        string selfName
    ) =>
        Build(
            from,
            toPub,
            NostrKinds.Chat,
            content,
            [
                [NostrTags.Call, secret],
                [NostrTags.SelfName, selfName],
            ],
            rumorAt
        );

    public static NostrEvent Control(
        Person from,
        string toPub,
        int kind,
        long rumorAt,
        params string[][] tags
    ) => Build(from, toPub, kind, "", tags, rumorAt);

    public static NostrEvent Thread(
        Person from,
        string toPub,
        string content,
        long rumorAt,
        string? subject,
        IReadOnlyList<string> otherPubs,
        params string[][] extra
    )
    {
        List<IReadOnlyList<string>> tags = [];
        foreach (var pub in otherPubs)
            tags.Add(["p", pub]);
        if (subject is not null)
            tags.Add(["subject", subject]);
        tags.AddRange(extra);
        return Build(from, toPub, NostrKinds.Chat, content, tags, rumorAt);
    }
}

internal static class RumorIds
{
    public static string Of(NostrEvent wrap, IReadOnlyList<KeyEntry> keys)
    {
        var rumor = Nip59.Unwrap(wrap, keys).Rumor!;
        return rumor.Id
            ?? EventId.Compute(
                rumor.Pubkey,
                rumor.CreatedAt,
                rumor.Kind,
                rumor.Tags,
                rumor.Content
            );
    }
}

internal static class RosterWraps
{
    public static NostrEvent Of(
        Person from,
        string toPub,
        string intent,
        string body,
        long rumorAt
    ) =>
        Wraps.Control(
            from,
            toPub,
            NostrKinds.Roster,
            rumorAt,
            [RosterDocument.IntentTag, intent],
            [RosterDocument.BodyTag, body]
        );

    public static ControlRumor Control(
        Person from,
        string intent,
        string body,
        long at,
        string id = "r"
    ) =>
        new(
            id,
            "wrap-" + id,
            NostrKinds.Roster,
            from.Pub,
            "default",
            at,
            [
                [RosterDocument.IntentTag, intent],
                [RosterDocument.BodyTag, body],
            ]
        );
}

using System.Security.Cryptography;
using Dg.Phone.Crypto;

namespace Dg.Phone.Nostr;

public sealed class GiftWrapper(TimeProvider time)
{
    public NostrEvent WrapTagged(
        RumorDraft draft,
        ReadOnlySpan<byte> senderSecret,
        string recipientPub
    ) => Wrap(draft, senderSecret, recipientPub, ephemeral: false);

    public NostrEvent WrapEphemeral(
        RumorDraft draft,
        ReadOnlySpan<byte> senderSecret,
        string recipientPub
    ) => Wrap(draft, senderSecret, recipientPub, ephemeral: true);

    public NostrEvent WrapProbe(ReadOnlySpan<byte> senderSecret, string recipientPub) =>
        Wrap(
            new RumorDraft(
                NostrKinds.Chat,
                NostrTags.ProbeTopic,
                [["t", NostrTags.ProbeTopic]]
            ),
            senderSecret,
            recipientPub,
            ephemeral: false
        );

    public NostrEvent Rumor(RumorDraft draft, ReadOnlySpan<byte> senderSecret, long createdAt)
    {
        ArgumentNullException.ThrowIfNull(draft.Content);
        ArgumentNullException.ThrowIfNull(draft.Tags);
        var senderPub = Convert.ToHexStringLower(Schnorr.GetPublicKey(senderSecret));
        return new NostrEvent
        {
            Id = EventId.Compute(senderPub, createdAt, draft.Kind, draft.Tags, draft.Content),
            Pubkey = senderPub,
            CreatedAt = createdAt,
            Kind = draft.Kind,
            Tags = draft.Tags,
            Content = draft.Content,
        };
    }

    public NostrEvent WrapRumor(
        NostrEvent rumor,
        ReadOnlySpan<byte> senderSecret,
        string recipientPub
    )
    {
        var seeds = WrapSeeds.Create(time, ephemeral: false);
        try
        {
            return Envelop(rumor, senderSecret, recipientPub, ephemeral: false, seeds);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(seeds.WrapSecret);
        }
    }

    internal static NostrEvent Build(
        RumorDraft draft,
        ReadOnlySpan<byte> senderSecret,
        string recipientPub,
        bool ephemeral,
        in WrapSeeds seeds
    )
    {
        ArgumentNullException.ThrowIfNull(draft.Content);
        ArgumentNullException.ThrowIfNull(draft.Tags);
        ArgumentNullException.ThrowIfNull(recipientPub);
        var senderPub = Convert.ToHexStringLower(Schnorr.GetPublicKey(senderSecret));
        var rumor = CreateRumor(draft, senderPub, recipientPub, seeds.RumorAt);
        return Envelop(rumor, senderSecret, recipientPub, ephemeral, seeds);
    }

    internal static NostrEvent Envelop(
        NostrEvent rumor,
        ReadOnlySpan<byte> senderSecret,
        string recipientPub,
        bool ephemeral,
        in WrapSeeds seeds
    )
    {
        ArgumentNullException.ThrowIfNull(rumor);
        ArgumentNullException.ThrowIfNull(recipientPub);
        Span<byte> recipient = stackalloc byte[Schnorr.PublicKeySize];
        if (!Hex.TryDecode(recipientPub, recipient))
            throw new NostrCryptoException(NostrCryptoException.InvalidKey);

        var senderPub = Convert.ToHexStringLower(Schnorr.GetPublicKey(senderSecret));
        var seal = Sign(
            new NostrEvent
            {
                Kind = NostrKinds.Seal,
                Content = Encrypt(
                    NostrJson.SerializeRumor(rumor),
                    senderSecret,
                    recipient,
                    seeds.SealNonce
                ),
                CreatedAt = seeds.SealAt,
                Tags = [],
                Pubkey = senderPub,
            },
            senderSecret,
            seeds.SealAux
        );
        return Sign(
            new NostrEvent
            {
                Kind = ephemeral ? NostrKinds.EphemeralGiftWrap : NostrKinds.GiftWrap,
                Content = Encrypt(
                    NostrJson.Serialize(seal),
                    seeds.WrapSecret,
                    recipient,
                    seeds.WrapNonce
                ),
                CreatedAt = seeds.WrapAt,
                Tags = [["p", recipientPub]],
                Pubkey = Convert.ToHexStringLower(Schnorr.GetPublicKey(seeds.WrapSecret)),
            },
            seeds.WrapSecret,
            seeds.WrapAux
        );
    }

    private NostrEvent Wrap(
        RumorDraft draft,
        ReadOnlySpan<byte> senderSecret,
        string recipientPub,
        bool ephemeral
    )
    {
        var seeds = WrapSeeds.Create(time, ephemeral);
        try
        {
            return Build(draft, senderSecret, recipientPub, ephemeral, seeds);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(seeds.WrapSecret);
        }
    }

    private static NostrEvent CreateRumor(
        RumorDraft draft,
        string senderPub,
        string recipientPub,
        long createdAt
    )
    {
        IReadOnlyList<IReadOnlyList<string>> tags = [["p", recipientPub], .. draft.Tags];
        return new NostrEvent
        {
            Id = EventId.Compute(senderPub, createdAt, draft.Kind, tags, draft.Content),
            Pubkey = senderPub,
            CreatedAt = createdAt,
            Kind = draft.Kind,
            Tags = tags,
            Content = draft.Content,
        };
    }

    private static string Encrypt(
        string plaintext,
        ReadOnlySpan<byte> secret,
        ReadOnlySpan<byte> peer,
        ReadOnlySpan<byte> nonce
    )
    {
        var conversation = Nip44.GetConversationKey(secret, peer);
        try
        {
            return Nip44.Encrypt(plaintext, conversation, nonce);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(conversation);
        }
    }

    private static NostrEvent Sign(
        NostrEvent template,
        ReadOnlySpan<byte> secret,
        ReadOnlySpan<byte> aux
    )
    {
        var id = EventId.Compute(
            template.Pubkey,
            template.CreatedAt,
            template.Kind,
            template.Tags,
            template.Content
        );
        var signature = Schnorr.Sign(Convert.FromHexString(id), secret, aux);
        return template with { Id = id, Sig = Convert.ToHexStringLower(signature) };
    }
}

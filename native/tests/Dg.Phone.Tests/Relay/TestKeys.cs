using System.Security.Cryptography;
using Dg.Phone.Nostr;

namespace Dg.Phone.Tests.Relay;

internal static class TestKeys
{
    public static KeyEntry New(string id = "default")
    {
        while (true)
        {
            var secret = RandomNumberGenerator.GetBytes(32);
            try
            {
                return new KeyEntry(
                    id,
                    Convert.ToHexStringLower(Schnorr.GetPublicKey(secret)),
                    secret
                );
            }
            catch (NostrCryptoException) { }
        }
    }

    public static NostrEvent Wrap(
        KeyEntry to,
        string text,
        long rumorAt,
        KeyEntry? from = null,
        long? wrapAt = null,
        IReadOnlyList<IReadOnlyList<string>>? tags = null
    )
    {
        var sender = from ?? New("sender");
        var seeds = WrapSeeds.Create(TimeProvider.System, ephemeral: false) with
        {
            RumorAt = rumorAt,
            SealAt = rumorAt - 10,
            WrapAt = wrapAt ?? rumorAt - 20,
        };
        return GiftWrapper.Build(
            new RumorDraft(NostrKinds.Chat, text, tags ?? []),
            sender.Secret,
            to.Pub,
            ephemeral: false,
            seeds
        );
    }

    public static string TextOf(NostrEvent wrap, KeyEntry key) =>
        Nip59.Unwrap(wrap, [key]).Rumor!.Content;
}

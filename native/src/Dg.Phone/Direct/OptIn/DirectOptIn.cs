using System.Text.Json;
using Dg.Phone.Receive;
using Dg.Phone.Store;

namespace Dg.Phone.Direct.OptIn;

/// <summary>The contact machines that this side opted in for a direct link.</summary>
internal static class DirectOptIn
{
    public const string Setting = PhoneStore.DirectLinksSetting;

    /// <summary>A value that is not a list of npubs opts nothing in.</summary>
    public static IReadOnlySet<string> Read(PhoneDb db)
    {
        ArgumentNullException.ThrowIfNull(db);
        HashSet<string> machines = new(StringComparer.Ordinal);
        foreach (var npub in ReadList(db))
        {
            if (NpubCodec.IsNpub(npub) && PhoneStore.FindContactByNpub(db, npub) is not null)
                machines.Add(npub);
        }
        return machines;
    }

    /// <summary>Reads the present value, so a change counts before the next watch tick.</summary>
    public static bool Has(PhoneDb db, string npub)
    {
        ArgumentNullException.ThrowIfNull(db);
        return ReadList(db).Contains(npub) && PhoneStore.FindContactByNpub(db, npub) is not null;
    }

    private static List<string> ReadList(PhoneDb db)
    {
        try
        {
            return SettingsJson.ReadStringArray(db.GetJson(Setting)) ?? [];
        }
        catch (JsonException)
        {
            return [];
        }
    }
}

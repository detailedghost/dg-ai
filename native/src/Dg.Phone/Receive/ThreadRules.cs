using System.Security.Cryptography;
using System.Text;
using Dg.Phone.Crypto;
using Dg.Phone.Nostr;
using Dg.Phone.Store;

namespace Dg.Phone.Receive;

public readonly record struct ThreadAdmission(ThreadKind Kind, string? KeyId);

public readonly record struct PendingCapRow(string RumorId, string Sender, long Ts);

public static class ThreadRules
{
    public const int MaxMembers = 16;
    public const int HeldPerSender = 5;
    public const int HeldTotal = 50;
    public const long FutureSkewSeconds = 5 * 60;

    public static string RoomId(IEnumerable<string> npubs)
    {
        SortedSet<string> unique = new(npubs, StringComparer.Ordinal);
        return Convert.ToHexStringLower(
            SHA256.HashData(Encoding.UTF8.GetBytes(string.Join('\n', unique)))
        );
    }

    /// <summary>The id of the row that a room message gets.</summary>
    public static string RowId(NostrEvent rumor)
    {
        ArgumentNullException.ThrowIfNull(rumor);
        return rumor.Id
            ?? EventId.Compute(rumor.Pubkey, rumor.CreatedAt, rumor.Kind, rumor.Tags, rumor.Content);
    }

    public static List<string> PTagPubs(IReadOnlyList<IReadOnlyList<string>> tags)
    {
        List<string> pubs = [];
        foreach (var tag in tags)
        {
            if (
                tag.Count < 2
                || tag[0] != "p"
                || !HandleRules.IsHex64(tag[1])
                || pubs.Contains(tag[1])
            )
                continue;
            pubs.Add(tag[1]);
        }
        return pubs;
    }

    public static bool HasInvalidPTag(IReadOnlyList<IReadOnlyList<string>> tags)
    {
        foreach (var tag in tags)
        {
            if (tag.Count > 0 && tag[0] == "p" && (tag.Count < 2 || !HandleRules.IsHex64(tag[1])))
                return true;
        }
        return false;
    }

    public static string? Subject(IReadOnlyList<IReadOnlyList<string>> tags)
    {
        foreach (var tag in tags)
        {
            if (tag.Count > 1 && tag[0] == "subject")
                return tag[1];
        }
        return null;
    }

    public static bool IsThreadRumor(IReadOnlyList<IReadOnlyList<string>> tags) =>
        PTagPubs(tags).Count > 1 || Subject(tags) is not null;

    public static List<string> ParticipantPubs(
        string pubkey,
        IReadOnlyList<IReadOnlyList<string>> tags
    )
    {
        List<string> pubs = HandleRules.IsHex64(pubkey) ? [pubkey] : [];
        foreach (var pub in PTagPubs(tags))
        {
            if (!pubs.Contains(pub))
                pubs.Add(pub);
        }
        return pubs;
    }

    public static string SlugHandle(string subject)
    {
        StringBuilder slug = new(subject.Length);
        var separator = false;
        foreach (var c in subject)
        {
            var folded = Fold(c);
            if (folded is >= 'a' and <= 'z' or >= '0' and <= '9')
            {
                if (separator && slug.Length > 0)
                    slug.Append('-');
                separator = false;
                slug.Append(folded);
                if (c == '\u0130')
                    separator = true;
            }
            else
            {
                separator = true;
            }
        }
        var clipped =
            slug.Length > HandleRules.MaxLength
                ? slug.ToString(0, HandleRules.MaxLength)
                : slug.ToString();
        var trimmed = clipped.TrimEnd('-');
        return HandleRules.IsHandle(trimmed) ? trimmed : "";
    }

    public static string ShortRoomHandle(string roomId)
    {
        var body = (roomId.Length > 8 ? roomId[..8] : roomId).ToLowerInvariant();
        return HandleRules.IsHandle(body) ? body : "thread";
    }

    public static string HandleBody(string? subject, string roomId)
    {
        var slug = subject is null ? "" : SlugHandle(subject);
        return slug.Length > 0 ? slug : ShortRoomHandle(roomId);
    }

    public static string DedupeHandle(string body, Func<string, bool> taken)
    {
        ArgumentNullException.ThrowIfNull(taken);
        var clipped = body.Length > HandleRules.MaxLength ? body[..HandleRules.MaxLength] : body;
        var stripped = clipped.TrimEnd('-');
        var normalized = stripped.Length > 0 ? stripped : "thread";
        var first = $"#{normalized}";
        if (!taken(first))
            return first;
        for (var n = 2; ; n++)
        {
            var suffix = $"-{n}";
            var room = HandleRules.MaxLength - suffix.Length;
            var trimmed = (normalized.Length > room ? normalized[..room] : normalized).TrimEnd('-');
            var candidate = $"#{(trimmed.Length > 0 ? trimmed : "t")}{suffix}";
            if (!taken(candidate))
                return candidate;
        }
    }

    public static string Direction(string senderNpub, IReadOnlyList<string> ownNpubs)
    {
        foreach (var own in ownNpubs)
        {
            if (own == senderNpub)
                return "out";
        }
        return "in";
    }

    public static ThreadView? Classify(
        NostrEvent rumor,
        IReadOnlyList<string> ownPubs,
        IReadOnlyDictionary<string, GateContact> contacts,
        long now,
        string openingKeyId,
        string openingPub
    )
    {
        if (!IsThreadRumor(rumor.Tags))
            return null;
        var memberPubs = ParticipantPubs(rumor.Pubkey, rumor.Tags);
        List<string> memberNpubs = new(memberPubs.Count);
        foreach (var pub in memberPubs)
            memberNpubs.Add(NpubCodec.FromHex(pub));
        var body = RumorBody.Of(rumor.Kind, rumor.Content, rumor.Tags);
        var view = new ThreadView(
            ThreadKind.Message,
            RoomId(memberNpubs),
            Subject(rumor.Tags),
            memberPubs,
            memberNpubs,
            RowId(rumor),
            NpubCodec.FromHex(rumor.Pubkey),
            rumor.CreatedAt,
            body.Text,
            DropReasons.ShortPubkey(rumor.Pubkey)
        )
        {
            Offer = body.Offer,
            Phi = body.Phi,
            FromExt = body.FromExt,
        };
        ThreadView Drop(DropReason reason) => view with { Kind = ThreadKind.Drop, Reason = reason };
        ThreadView Hold() => view with { Kind = ThreadKind.Hold };

        if (rumor.CreatedAt < now - PhoneDb.MessageTtlSeconds)
            return Drop(DropReason.TooOld);
        if (memberPubs.Count > MaxMembers)
            return Drop(DropReason.TooLarge);
        var senderIsUs = Contains(ownPubs, rumor.Pubkey);
        if (!senderIsUs && !contacts.ContainsKey(rumor.Pubkey))
            return Drop(DropReason.NoMatch);
        if (HasInvalidPTag(rumor.Tags))
            return Hold();
        string? ownInRoom = null;
        var ownCount = 0;
        foreach (var pub in memberPubs)
        {
            if (!Contains(ownPubs, pub))
                continue;
            ownCount++;
            ownInRoom ??= pub;
        }
        if (ownCount != 1 || ownInRoom != openingPub)
            return Hold();
        string? shared = null;
        foreach (var pub in memberPubs)
        {
            if (Contains(ownPubs, pub))
                continue;
            if (!contacts.TryGetValue(pub, out var contact))
                return Hold();
            if (shared is not null && shared != contact.KeyId)
                return Hold();
            shared ??= contact.KeyId;
        }
        if (shared is null || shared != openingKeyId)
            return Hold();
        if (rumor.CreatedAt > now + FutureSkewSeconds)
            return Drop(DropReason.AheadOfClock);
        return view with { Kind = ThreadKind.Message, KeyId = shared };
    }

    public static ThreadAdmission LiveAdmission(
        IReadOnlyList<string> memberNpubs,
        string senderNpub,
        IReadOnlyList<GateContact> own,
        IReadOnlyList<GateContact> contacts
    )
    {
        var senderIsUs = false;
        foreach (var entry in own)
            senderIsUs |= entry.Npub == senderNpub;
        GateContact? senderContact = Find(contacts, senderNpub);
        if (!senderIsUs && senderContact is null)
            return new ThreadAdmission(ThreadKind.Drop, null);
        if (memberNpubs.Count > MaxMembers)
            return new ThreadAdmission(ThreadKind.Drop, null);
        string? ownInRoom = null;
        var ownCount = 0;
        foreach (var npub in memberNpubs)
        {
            if (Find(own, npub) is null)
                continue;
            ownCount++;
            ownInRoom ??= npub;
        }
        if (ownCount != 1)
            return new ThreadAdmission(ThreadKind.Hold, null);
        string? shared = null;
        foreach (var npub in memberNpubs)
        {
            if (Find(own, npub) is not null)
                continue;
            if (Find(contacts, npub) is not { } contact)
                return new ThreadAdmission(ThreadKind.Hold, null);
            if (shared is not null && shared != contact.KeyId)
                return new ThreadAdmission(ThreadKind.Hold, null);
            shared ??= contact.KeyId;
        }
        var ownKey = Find(own, ownInRoom!);
        return shared is null || ownKey?.KeyId != shared
            ? new ThreadAdmission(ThreadKind.Hold, null)
            : new ThreadAdmission(ThreadKind.Message, shared);
    }

    public static List<string> PendingIdsToDrop(
        IReadOnlyList<PendingCapRow> rows,
        int perSender = HeldPerSender,
        int total = HeldTotal
    )
    {
        List<PendingCapRow> newestFirst = [.. rows];
        newestFirst.Sort(
            static (left, right) =>
                left.Ts != right.Ts
                    ? right.Ts.CompareTo(left.Ts)
                    : string.CompareOrdinal(left.RumorId, right.RumorId)
        );
        Dictionary<string, int> counts = new(StringComparer.Ordinal);
        HashSet<string> keep = new(StringComparer.Ordinal);
        foreach (var row in newestFirst)
        {
            counts.TryGetValue(row.Sender, out var count);
            if (count >= perSender || keep.Count >= total)
                continue;
            counts[row.Sender] = count + 1;
            keep.Add(row.RumorId);
        }
        List<string> drop = [];
        foreach (var row in rows)
        {
            if (!keep.Contains(row.RumorId))
                drop.Add(row.RumorId);
        }
        return drop;
    }

    public static string HeldLogLine(string roomId) =>
        $"phone: held group {(roomId.Length > 8 ? roomId[..8] : roomId)}";

    private static char Fold(char c) =>
        c switch
        {
            >= 'A' and <= 'Z' => (char)(c + ('a' - 'A')),
            '\u212A' => 'k',
            '\u0130' => 'i',
            _ => c,
        };

    private static bool Contains(IReadOnlyList<string> values, string value)
    {
        for (var i = 0; i < values.Count; i++)
        {
            if (string.Equals(values[i], value, StringComparison.Ordinal))
                return true;
        }
        return false;
    }

    private static GateContact? Find(IReadOnlyList<GateContact> entries, string npub)
    {
        foreach (var entry in entries)
        {
            if (entry.Npub == npub)
                return entry;
        }
        return null;
    }
}

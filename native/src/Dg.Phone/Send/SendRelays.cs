using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Store;

namespace Dg.Phone.Send;

internal sealed record OutgoingRelays(
    IReadOnlyList<string> Relays,
    IReadOnlyList<string> Queried,
    IReadOnlyList<string> Recipient
);

/// <summary>Current is false for a list past its cache time, which the recipient may no longer read.</summary>
internal readonly record struct InboxLookup(IReadOnlyList<string> Relays, bool Current);

internal static class SendRelays
{
    public const int MaxPublishRelays = 10;
    public const int InboxKind = 10050;
    public const long InboxCacheSeconds = 10 * 60;
    public const long InboxPartialCacheSeconds = 60;
    public static readonly TimeSpan InboxLookup = TimeSpan.FromSeconds(2);

    private const int InboxLookupLimit = 5;
    private static readonly TimeSpan LookupHandover = TimeSpan.FromMilliseconds(250);

    public static List<string> PublishRelaySet(
        IReadOnlyList<string> inbox,
        IReadOnlyList<string> card,
        IReadOnlyList<string> own
    )
    {
        var inboxList = CanonicalList(inbox, RelayCanon.CanonicalWss);
        var cardList = CanonicalList(card, RelayCanon.Canonical);
        var ownList = CanonicalList(own, RelayCanon.Canonical);
        var keepCard = cardList.Count > 0 ? cardList[0] : null;
        string? keepOwn = null;
        foreach (var url in ownList)
        {
            if (!string.Equals(url, keepCard, StringComparison.Ordinal))
            {
                keepOwn = url;
                break;
            }
        }
        List<string> kept = [];
        if (keepCard is not null)
            kept.Add(keepCard);
        if (keepOwn is not null)
            kept.Add(keepOwn);
        var inboxCap = Math.Max(0, MaxPublishRelays - kept.Count);
        List<string> ordered = [.. inboxList.Take(inboxCap), .. kept, .. cardList, .. ownList];
        List<string> result = [];
        HashSet<string> seen = new(StringComparer.Ordinal);
        foreach (var url in ordered)
        {
            if (!seen.Add(url))
                continue;
            result.Add(url);
            if (result.Count >= MaxPublishRelays)
                break;
        }
        return result;
    }

    public static List<string> RelaysFromInboxEvent(NostrEvent value)
    {
        List<string> relays = [];
        foreach (var tag in value.Tags)
        {
            if (tag.Count < 2 || tag[0] != "relay")
                continue;
            if (RelayCanon.CanonicalWss(tag[1]) is { } canonical && !relays.Contains(canonical))
                relays.Add(canonical);
        }
        return relays;
    }

    public static async ValueTask<InboxLookup> LookupInboxAsync(
        IRelayPool pool,
        IReadOnlyList<string> relays,
        string pubkey,
        PhoneDb db,
        long now,
        TimeSpan timeout,
        TimeProvider time,
        CancellationToken cancellationToken
    )
    {
        if (TryReadCache(db, pubkey, now, InboxCacheSeconds) is { } cached)
            return new(cached, Current: true);
        if (relays.Count == 0 || pubkey.Length == 0)
            return new([], Current: true);
        using var query = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        try
        {
            var answer = await pool.QueryAnsweredAsync(
                    relays,
                    new RelayFilter
                    {
                        Kinds = [InboxKind],
                        Authors = [pubkey],
                        Limit = InboxLookupLimit,
                    },
                    timeout,
                    query.Token
                )
                .AsTask()
                .WaitAsync(timeout + LookupHandover, time, query.Token)
                .ConfigureAwait(false);
            NostrEvent? newest = null;
            foreach (var found in answer.Events)
            {
                if (
                    found.Kind == InboxKind
                    && string.Equals(found.Pubkey, pubkey, StringComparison.Ordinal)
                    && EventSignature.IsValid(found)
                    && (newest is null || Replaces(found, newest))
                )
                    newest = found;
            }
            var list = newest is null ? [] : RelaysFromInboxEvent(newest);
            if (newest is null && !answer.Complete)
                return LastKnown(db, pubkey, now);
            try
            {
                db.WriteInboxRelayCache(
                    pubkey,
                    list,
                    answer.Complete ? now : now - InboxCacheSeconds + InboxPartialCacheSeconds
                );
            }
            catch (Microsoft.Data.Sqlite.SqliteException) { }
            return new(list, Current: true);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            return LastKnown(db, pubkey, now);
        }
        finally
        {
            await query.CancelAsync().ConfigureAwait(false);
        }
    }

    private static bool Replaces(NostrEvent found, NostrEvent kept) =>
        found.CreatedAt > kept.CreatedAt
        || (found.CreatedAt == kept.CreatedAt && string.CompareOrdinal(found.Id, kept.Id) < 0);

    private static InboxLookup LastKnown(PhoneDb db, string pubkey, long now) =>
        new(TryReadCache(db, pubkey, now, long.MaxValue) ?? [], Current: false);

    /// <summary>The cache only helps a send, so a database fault counts as no entry.</summary>
    private static IReadOnlyList<string>? TryReadCache(PhoneDb db, string pubkey, long now, long ttlSeconds)
    {
        try
        {
            return db.ReadInboxRelayCache(pubkey, now, ttlSeconds);
        }
        catch (Microsoft.Data.Sqlite.SqliteException)
        {
            return null;
        }
    }

    public static async ValueTask<OutgoingRelays> OutgoingAsync(
        IRelayPool pool,
        PhoneDb db,
        IReadOnlyList<string> card,
        IReadOnlyList<string> own,
        string pubkey,
        TimeSpan timeout,
        TimeProvider time,
        CancellationToken cancellationToken
    )
    {
        var queried = PublishRelaySet([], card, own);
        var inbox = await LookupInboxAsync(
                pool,
                queried,
                pubkey,
                db,
                time.GetUtcNow().ToUnixTimeSeconds(),
                timeout,
                time,
                cancellationToken
            )
            .ConfigureAwait(false);
        var relays = inbox.Current
            ? PublishRelaySet(inbox.Relays, card, own)
            : AddOutdated(queried, inbox.Relays);
        var theirs = RecipientRelaySet(inbox.Current ? inbox.Relays : [], card);
        List<string> recipient = [];
        foreach (var relay in relays)
        {
            if (theirs.Contains(relay))
                recipient.Add(relay);
        }
        return new OutgoingRelays(relays, queried, recipient);
    }

    internal static HashSet<string> RecipientRelaySet(IReadOnlyList<string> inbox, IReadOnlyList<string> card) =>
        [.. CanonicalList(inbox, RelayCanon.CanonicalWss), .. CanonicalList(card, RelayCanon.Canonical)];

    /// <summary>An outdated list only fills the places that the card and our own relays leave free.</summary>
    private static List<string> AddOutdated(List<string> relays, IReadOnlyList<string> outdated)
    {
        List<string> result = [.. relays];
        foreach (var url in CanonicalList(outdated, RelayCanon.CanonicalWss))
        {
            if (result.Count < MaxPublishRelays && !result.Contains(url))
                result.Add(url);
        }
        return result;
    }

    private static List<string> CanonicalList(
        IReadOnlyList<string> urls,
        Func<string, string?> canonical
    )
    {
        List<string> list = [];
        foreach (var url in urls)
        {
            if (canonical(url) is { } found)
                list.Add(found);
        }
        return list;
    }
}

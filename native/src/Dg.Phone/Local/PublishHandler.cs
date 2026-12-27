using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;

namespace Dg.Phone.Local;

internal sealed class PublishHandler(IRelayPool pool, Func<IReadOnlyList<string>> ownRelays, Func<long> confirmMs, TimeProvider time)
{
    private const string Unconfirmed = "unconfirmed";
    private static readonly string LongestReason = new('\uffff', RelayPublisher.ReasonLimit);

    public async ValueTask<LocalReply> HandleAsync(LocalRequest request, CancellationToken ct)
    {
        try
        {
            if (Refusal(request, out var relays) is { } refusal)
                return Refuse(refusal);
            var report = await RelayPublisher.PublishAsync(pool, relays, request.Event!, new PublishOptions { ConfirmMs = confirmMs() }, time, ct).ConfigureAwait(false);
            List<RelayOutcome> results = new(report.Results.Count);
            foreach (var result in report.Results)
                results.Add(new RelayOutcome(result.Relay, Status(result.Status), result.Reason.Length == 0 ? null : result.Reason));
            return Served(results);
        }
        catch (Exception e) when (e is not (OperationCanceledException or OutOfMemoryException))
        {
            return Refuse("publish-failed");
        }
    }

    private string? Refusal(LocalRequest request, out List<string> relays)
    {
        relays = [];
        if (request.Event is not { Pubkey: not null, Content: not null, Tags: not null } value)
            return "bad-event";
        if (value.Kind != NostrKinds.GiftWrap)
            return "bad-kind";
        if (!EventSignature.IsValid(value))
            return "bad-signature";
        if (request.To is not { } to || !NpubCodec.IsNpub(to))
            return "bad-recipient";
        if (AddressedTo(value.Tags) != NpubCodec.ToHex(to))
            return "bad-recipient";
        if (request.Mode is not LocalProtocol.Full)
            return "bad-mode";
        if (request.Relays is not { Count: <= LocalProtocol.MaxRelays } card)
            return "bad-relays";
        List<string> cardRelays = [];
        foreach (var url in card)
        {
            if (url is null || RelayUrl.Normalize(url) is not { } normalized)
                return "bad-relays";
            cardRelays.Add(normalized);
        }
        List<string> own = [];
        foreach (var url in ownRelays())
        {
            if (url is not null && RelayUrl.Normalize(url) is { } normalized)
                own.Add(normalized);
        }
        relays = RelaySet(cardRelays, own);
        return relays.Count == 0 || !ReplyFits(relays) ? "bad-relays" : null;
    }

    private static bool ReplyFits(List<string> relays)
    {
        List<RelayOutcome> longest = [.. relays.Select(relay => new RelayOutcome(relay, Unconfirmed, LongestReason))];
        return LocalJson.Write(Served(longest)).Length <= LocalProtocol.MaxFrameBytes;
    }

    private static LocalReply Served(List<RelayOutcome> results) =>
        new()
        {
            Op = LocalProtocol.PublishOp,
            Ok = true,
            Via = LocalProtocol.ViaRelay,
            Results = results,
        };

    /// <summary>At most ten relays. One card relay and one own relay always stay, as in <c>publishRelaySet</c> of the Bun phone.</summary>
    private static List<string> RelaySet(List<string> card, List<string> own)
    {
        var keptCard = card is [var first, ..] ? first : null;
        var keptOwn = own.Find(url => url != keptCard);
        IEnumerable<string?> ordered = [keptCard, keptOwn, .. card, .. own];
        return [.. ordered.OfType<string>().Distinct(StringComparer.Ordinal).Take(LocalProtocol.MaxPublishRelays)];
    }

    private static string? AddressedTo(IReadOnlyList<IReadOnlyList<string>> tags)
    {
        foreach (var tag in tags)
        {
            if (tag is { Count: > 0 } && tag[0] == "p")
                return tag.Count > 1 ? tag[1] : null;
        }
        return null;
    }

    private static LocalReply Refuse(string error) =>
        new()
        {
            Op = LocalProtocol.PublishOp,
            Ok = false,
            Error = error,
        };

    private static string Status(RelayStatus status) =>
        status switch
        {
            RelayStatus.Ok => "ok",
            RelayStatus.Unconfirmed => Unconfirmed,
            _ => "rejected",
        };
}

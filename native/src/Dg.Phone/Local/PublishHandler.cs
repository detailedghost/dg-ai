using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Send;

namespace Dg.Phone.Local;

internal sealed class PublishHandler(WrapRouter router, Func<IReadOnlyList<string>> ownRelays, Func<long> confirmMs)
{
    private const string Unconfirmed = "unconfirmed";
    private static readonly string LongestReason = new('\uffff', RelayPublisher.ReasonLimit);

    public async ValueTask<LocalReply> HandleAsync(LocalRequest request, CancellationToken ct)
    {
        try
        {
            if (Refusal(request, out var relays) is { } refusal)
                return Refuse(refusal);
            var wrap = new WrapRequest(request.Event!, request.To!, relays, request.Mode == LocalProtocol.FirstOk, ConfirmWindow(request.ConfirmMs) ?? confirmMs(), ReplyFits);
            if (await router.TrySendAsync(wrap, ct).ConfigureAwait(false) is not { } outcome)
                return Refuse("bad-relays");
            var report = outcome.Report;
            List<RelayOutcome> results = new(report.Results.Count);
            foreach (var result in report.Results)
                results.Add(new RelayOutcome(result.Relay, Status(result.Status), result.Reason.Length == 0 ? null : result.Reason));
            return Served(outcome.Via, results);
        }
        catch (Exception e) when (e is not (OperationCanceledException or OutOfMemoryException))
        {
            return Refuse(LocalProtocol.PublishFailed);
        }
    }

    private static long? ConfirmWindow(long? requested) =>
        requested is > 0 ? Math.Clamp(requested.Value, PublishConfirm.MinMs, PublishConfirm.MaxMs) : null;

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
        if (request.Mode is not (LocalProtocol.FirstOk or LocalProtocol.Full))
            return "bad-mode";
        if (request.Relays is not { Count: <= LocalProtocol.MaxRelays } card)
            return "bad-relays";
        HashSet<string> seen = new(StringComparer.Ordinal);
        foreach (var url in card)
        {
            if (url is null || RelayCanon.Canonical(url) is not { } canonical)
                return "bad-relays";
            if (seen.Add(canonical))
                relays.Add(canonical);
        }
        return SendRelays.PublishRelaySet([], relays, ownRelays()).Count == 0 ? "bad-relays" : null;
    }

    private static bool ReplyFits(IReadOnlyList<string> relays)
    {
        List<RelayOutcome> longest = [.. relays.Select(relay => new RelayOutcome(relay, Unconfirmed, LongestReason))];
        return LocalJson.Write(Served(RouteVia.Relay, longest)).Length <= LocalProtocol.MaxFrameBytes;
    }

    private static LocalReply Served(string via, List<RelayOutcome> results) =>
        new()
        {
            Op = LocalProtocol.PublishOp,
            Ok = true,
            Via = via,
            Results = results,
        };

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

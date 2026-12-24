using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;

namespace Dg.Phone.Local;

internal sealed class PublishHandler(IRelayPool pool, Func<IReadOnlyList<string>> ownRelays, long confirmMs, TimeProvider time)
{
    public async ValueTask<LocalReply> HandleAsync(LocalRequest request, CancellationToken ct)
    {
        try
        {
            if (Refusal(request, out var relays) is { } refusal)
                return Refuse(refusal);
            var report = await RelayPublisher.PublishAsync(pool, relays, request.Event!, new PublishOptions { ConfirmMs = confirmMs }, time, ct).ConfigureAwait(false);
            List<RelayOutcome> results = new(report.Results.Count);
            foreach (var result in report.Results)
                results.Add(new RelayOutcome(result.Relay, Status(result.Status), result.Reason.Length == 0 ? null : result.Reason));
            return new LocalReply
            {
                Op = LocalProtocol.PublishOp,
                Ok = true,
                Via = LocalProtocol.ViaRelay,
                Results = results,
            };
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
        if (request.Mode is not (LocalProtocol.FirstOk or LocalProtocol.Full))
            return "bad-mode";
        if (request.Relays is not { Count: <= LocalProtocol.MaxRelays } card)
            return "bad-relays";
        HashSet<string> seen = new(StringComparer.Ordinal);
        foreach (var url in card)
        {
            if (url is null || RelayUrl.Normalize(url) is not { } normalized)
                return "bad-relays";
            if (seen.Add(normalized))
                relays.Add(normalized);
        }
        foreach (var own in ownRelays())
        {
            if (own is not null && RelayUrl.Normalize(own) is { } normalized && seen.Add(normalized))
                relays.Add(normalized);
        }
        return relays.Count == 0 ? "bad-relays" : null;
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
            RelayStatus.Unconfirmed => "unconfirmed",
            _ => "rejected",
        };
}

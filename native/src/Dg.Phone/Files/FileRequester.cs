using System.Text.RegularExpressions;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Files;

public sealed record FileTarget(
    string X,
    long Size,
    string SenderPub,
    KeyEntry Key,
    IReadOnlyList<string> Relays
);

public sealed partial class FileRequester(
    IRelayPool pool,
    WormholeClient wormhole,
    TimeProvider time
)
{
    public const int MaxCipherBytes = ImageCodec.MaxImageBytes + ImageCodec.GcmTagBytes;

    [GeneratedRegex(@"^[0-9a-f]{64}\z")]
    private static partial Regex XPattern();

    public async ValueTask<FileFetch> RequestAsync(
        FileTarget target,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(target);
        if (!XPattern().IsMatch(target.X) || target.Size <= 0)
            return FileFetch.Fail(FetchReason.BadOffer);
        if (target.Size > MaxCipherBytes)
            return FileFetch.Fail(FetchReason.TooLarge);
        try
        {
            await wormhole.EnsureAsync(cancellationToken);
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            return FileFetch.Fail(
                cancellationToken.IsCancellationRequested
                    ? FetchReason.Timeout
                    : FetchReason.ToolUnavailable
            );
        }
        if (cancellationToken.IsCancellationRequested)
            return FileFetch.Fail(FetchReason.Timeout);
        var code = WormholePins.NewCode();
        var wrapped = new GiftWrapper(time).WrapTagged(
            new RumorDraft(NostrKinds.FileRequest, "", [["x", target.X], ["code", code]]),
            target.Key.Secret,
            target.SenderPub
        );
        PublishReport? report;
        try
        {
            report = await RelayPublisher.PublishAsync(
                pool,
                target.Relays,
                wrapped,
                null,
                time,
                cancellationToken
            );
        }
        catch (Exception e) when (e is not OutOfMemoryException and not OperationCanceledException)
        {
            report = null;
        }
        if (report is not { ShouldSaveOutgoing: true })
            return FileFetch.Fail(FetchReason.RequestNotSent);
        return await wormhole.ReceiveAsync(code, target.X, target.Size, cancellationToken);
    }
}

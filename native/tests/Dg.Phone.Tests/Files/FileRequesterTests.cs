using System.Net;
using Dg.Phone.Files;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Files;

public sealed class FileRequesterTests : IDisposable
{
    private readonly FilesRig _rig = new();
    private readonly string _x = new('a', 64);

    public void Dispose() => _rig.Dispose();

    private FileTarget Target(long size = 64, string? x = null) =>
        new(x ?? _x, size, _rig.Peer.Pub, _rig.MeKey, [FilesRig.RelayUrl]);

    private FileRequester Requester() => new(_rig.Pool, _rig.Wormhole, _rig.Time);

    [Fact]
    public async Task RequestAsync_Offer_PublishesAWrappedRequestWithXAndAFreshCode()
    {
        _rig.Fake.Receive = FakeReceiveMode.Hang;
        using var source = new CancellationTokenSource();

        var pending = Requester().RequestAsync(Target(), source.Token).AsTask();
        await FilesRig.WaitUntilAsync(() => _rig.Pool.Events.Count == 1);
        await source.CancelAsync();
        await pending;

        var wrapped = Assert.Single(_rig.Pool.Events);
        Assert.Equal(NostrKinds.GiftWrap, wrapped.Kind);
        var rumor = Nip59.Unwrap(wrapped, [_rig.Peer.Key()]).Rumor!;
        Assert.Equal(NostrKinds.FileRequest, rumor.Kind);
        Assert.Equal("", rumor.Content);
        Assert.Equal(_x, Dg.Phone.Receive.RumorBody.TagValue(rumor.Tags, "x"));
        Assert.Matches(WormholePins.CodePattern(), Dg.Phone.Receive.RumorBody.TagValue(rumor.Tags, "code")!);
        Assert.Equal(_rig.MeKey.Pub, rumor.Pubkey);
    }

    [Fact]
    public async Task RequestAsync_EveryRelayRefuses_ReportsRequestNotSentAndRunsNoReceive()
    {
        _rig.Pool.Ack = static (_, _) => ValueTask.FromResult(new PublishAck(false, "blocked: nope"));

        var result = await Requester().RequestAsync(Target(), TestContext.Current.CancellationToken);

        Assert.Equal(FetchReason.RequestNotSent, result.Reason);
        Assert.Empty(_rig.Fake.Runs);
    }

    [Fact]
    public async Task RequestAsync_PublishThrows_ReportsRequestNotSent()
    {
        _rig.Pool.PublishFault = static () => new IOException("socket closed");

        var result = await Requester().RequestAsync(Target(), TestContext.Current.CancellationToken);

        Assert.Equal(FetchReason.RequestNotSent, result.Reason);
    }

    [Fact]
    public async Task RequestAsync_ToolCannotBeDownloaded_ReportsToolUnavailableAndPublishesNothing()
    {
        _rig.Fake.Download = static () => new HttpResponseMessage(HttpStatusCode.NotFound);

        var result = await Requester().RequestAsync(Target(), TestContext.Current.CancellationToken);

        Assert.Equal(FetchReason.ToolUnavailable, result.Reason);
        Assert.Empty(_rig.Pool.Events);
    }

    [Fact]
    public async Task RequestAsync_AlreadyCanceled_PublishesNothingAndReportsTimeout()
    {
        using var source = new CancellationTokenSource();
        await source.CancelAsync();

        var result = await Requester().RequestAsync(Target(), source.Token);

        Assert.Equal(FetchReason.Timeout, result.Reason);
        Assert.Empty(_rig.Pool.Events);
        Assert.Empty(_rig.Fake.Runs);
    }

    [Theory]
    [InlineData("nothex", 64, FetchReason.BadOffer)]
    [InlineData("a", 0, FetchReason.BadOffer)]
    [InlineData("a", -1, FetchReason.BadOffer)]
    [InlineData("a", FileRequester.MaxCipherBytes + 1, FetchReason.TooLarge)]
    public async Task RequestAsync_BadOfferOrOversizedSize_IsRefusedBeforeAnyRequest(
        string x,
        long size,
        string reason
    )
    {
        var target = Target(size, x.Length == 1 ? new string(x[0], 64) : x);

        var result = await Requester().RequestAsync(target, TestContext.Current.CancellationToken);

        Assert.Equal(reason, result.Reason);
        Assert.Empty(_rig.Pool.Events);
    }
}

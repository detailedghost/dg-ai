using System.Security.Cryptography;
using Dg.Phone.Crypto;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Send;

namespace Dg.Phone.Tests.Send;

public sealed class RoomFanoutTests
{
    private static readonly byte[] Secret = SHA256.HashData("room:sender"u8);

    private static RoomMember Member(int n)
    {
        var pub = Convert.ToHexStringLower(Schnorr.GetPublicKey(SHA256.HashData([(byte)n])));
        return new RoomMember($"+m{n}", Nip19.EncodeNpub(Convert.FromHexString(pub)), pub, n == 0);
    }

    private static WrapOutcome Ok(string relay) =>
        new(RouteVia.Relay, new PublishReport([relay], [], [], [new RelayResult(relay, RelayStatus.Ok)]));

    private static (GiftWrapper Wrapper, NostrEvent Rumor) Rumor()
    {
        var wrapper = new GiftWrapper(TimeProvider.System);
        return (wrapper, wrapper.Rumor(new RumorDraft(14, "hello", [["p", Member(1).Pub]]), Secret, 1_800_000_000));
    }

    [Fact]
    public async Task SendAsync_ManyMembers_SendsFourAtATimeAndKeepsMemberOrder()
    {
        var (wrapper, rumor) = Rumor();
        var members = Enumerable.Range(0, 9).Select(Member).ToList();
        var running = 0;
        var peak = 0;
        var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        var sending = RoomFanout.SendAsync(
            wrapper,
            Secret,
            rumor,
            members,
            async (member, wrap, ct) =>
            {
                var now = Interlocked.Increment(ref running);
                int seen;
                while (now > (seen = Volatile.Read(ref peak)) && Interlocked.CompareExchange(ref peak, now, seen) != seen)
                    continue;
                await gate.Task;
                Interlocked.Decrement(ref running);
                return Ok(member.Handle);
            },
            TestContext.Current.CancellationToken
        ).AsTask();
        for (var spin = 0; spin < 500 && Volatile.Read(ref running) < RoomFanout.Concurrency; spin++)
            await Task.Delay(2, TestContext.Current.CancellationToken);
        await Task.Delay(30, TestContext.Current.CancellationToken);
        Assert.Equal(RoomFanout.Concurrency, Volatile.Read(ref running));
        gate.SetResult();
        var sent = await sending;

        Assert.Equal(RoomFanout.Concurrency, peak);
        Assert.Equal(rumor.Id, sent.RumorId);
        Assert.Equal(members.Select(m => m.Handle), sent.Members.Select(m => m.Member.Handle));
        Assert.All(sent.Members, m => Assert.Equal([m.Member.Handle], m.RelaysOk));
    }

    [Fact]
    public async Task SendAsync_ASendThrows_ReportsThatMemberAsFailedWithNoRelay()
    {
        var (wrapper, rumor) = Rumor();
        var members = Enumerable.Range(0, 3).Select(Member).ToList();

        var sent = await RoomFanout.SendAsync(
            wrapper,
            Secret,
            rumor,
            members,
            (member, wrap, ct) =>
                member.Handle == "+m1"
                    ? throw new InvalidOperationException("lookup exploded")
                    : ValueTask.FromResult(Ok(member.Handle)),
            TestContext.Current.CancellationToken
        );

        Assert.Equal([new RelayFailure("", "lookup exploded")], sent.Members[1].RelaysFailed);
        Assert.Empty(sent.Members[1].RelaysOk);
        Assert.Null(sent.Members[1].Via);
        Assert.Equal(["+m0"], sent.Members[0].RelaysOk);
        Assert.Equal(["+m2"], sent.Members[2].RelaysOk);
    }

    [Fact]
    public async Task SendAsync_EachMemberGetsItsOwnWrapOfOneRumor()
    {
        var (wrapper, rumor) = Rumor();
        var members = Enumerable.Range(0, 3).Select(Member).ToList();
        List<NostrEvent> wraps = [];

        await RoomFanout.SendAsync(
            wrapper,
            Secret,
            rumor,
            members,
            (member, wrap, ct) =>
            {
                lock (wraps)
                    wraps.Add(wrap);
                return ValueTask.FromResult(Ok(member.Handle));
            },
            TestContext.Current.CancellationToken
        );

        Assert.Equal(3, wraps.Select(w => w.Id).Distinct().Count());
        Assert.All(wraps, w => Assert.Equal(1059, w.Kind));
        Assert.Equal(
            members.Select(m => m.Pub).Order(StringComparer.Ordinal),
            wraps.Select(w => w.Tags[0][1]).Order(StringComparer.Ordinal)
        );
    }
}

using System.Text;
using Dg.Core.Transport.Ipc;
using Dg.Phone.Local;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Relay;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Local;

public sealed class LocalHardeningTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public void Hub_SubscriberThatNeverDrains_IsToldItOverflowed()
    {
        var hub = new SubscribeHub();
        var overflowed = 0;
        hub.Add(() => overflowed++);

        for (var i = 0; i < LocalProtocol.SubscriberQueue; i++)
            hub.Publish(new MessageInserted($"m{i}", null, null));
        Assert.Equal(0, overflowed);
        hub.Publish(new MessageInserted("one-too-many", null, null));

        Assert.Equal(1, overflowed);
    }

    [Fact]
    public async Task Hub_OneBadSubscriber_DoesNotStopTheOthersFromGettingTheRow()
    {
        var hub = new SubscribeHub();
        for (var i = 0; i < LocalProtocol.SubscriberQueue; i++)
            hub.Add(() => throw new ObjectDisposedException("client")).Offer(new MessageInserted("fill", null, null));
        var bad = hub.Add(() => throw new InvalidOperationException());
        for (var i = 0; i < LocalProtocol.SubscriberQueue; i++)
            bad.Offer(new MessageInserted("fill", null, null));
        var good = hub.Add(() => { });

        hub.Publish(new MessageInserted("row", null, null));

        Assert.True(await good.Rows.WaitToReadAsync(Ct));
        Assert.True(good.Rows.TryRead(out var row));
        Assert.Equal("row", row.Id);
    }

    [Fact]
    public async Task Accept_OneFailure_LogsAndKeepsServing()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgh").FullName;
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();
        var unix = IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
        List<string> logs = [];
        await using var server = LocalServer.StartWith(
            new FlakyAcceptor(unix),
            new LocalServerOptions
            {
                PhoneRoot = root,
                Db = db,
                Pool = new FakePool(),
                OwnRelays = () => [],
                Time = TimeProvider.System,
                Log = line =>
                {
                    lock (logs)
                        logs.Add(line);
                },
            }
        );
        try
        {
            await using var client = await LocalClient.ConnectAsync(root, Ct);

            Assert.NotNull(client);
            Assert.Single(logs);
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task Publish_NullPubkey_GetsAnErrorReply()
    {
        await using var rig = LocalRig.With(new FakePool());
        await using var raw = await rig.RawAsync();

        await raw.WriteAsync(
            Dg.Core.Plugins.Contract.FrameFlags.None,
            5,
            """{"op":"publish","event":{"pubkey":null,"content":"x","tags":[],"created_at":1,"kind":1059},"to":"x","relays":[],"mode":"full"}"""u8.ToArray(),
            Ct
        );
        var reply = LocalJson.ReadReply((await raw.ReadAsync(Ct))!.Value.Payload)!;

        Assert.False(reply.Ok);
        Assert.NotNull(reply.Error);
    }

    [Fact]
    public async Task Publish_NullRelayInTheList_GetsAnErrorReply()
    {
        var pool = new FakePool();
        var to = TestKeys.New("to");
        var wrap = TestKeys.Wrap(to, "hi", 1_800_000_000);
        await using var rig = LocalRig.With(pool);
        await using var raw = await rig.RawAsync();
        var json = new StringBuilder("{\"op\":\"publish\",\"event\":")
            .Append(System.Text.Json.JsonSerializer.Serialize(wrap, Dg.Phone.Nostr.NostrJsonContext.Default.NostrEvent))
            .Append(",\"to\":\"")
            .Append(Dg.Phone.Receive.NpubCodec.FromHex(to.Pub))
            .Append("\",\"relays\":[null],\"mode\":\"full\"}");

        await raw.WriteAsync(Dg.Core.Plugins.Contract.FrameFlags.None, 6, Encoding.UTF8.GetBytes(json.ToString()), Ct);
        var reply = LocalJson.ReadReply((await raw.ReadAsync(Ct))!.Value.Payload)!;

        Assert.Equal("bad-relays", reply.Error);
        Assert.Empty(pool.Published);
    }

    [Fact]
    public async Task Publish_OwnRelaySpelledDifferently_IsSentOnceNotTwice()
    {
        var pool = new FakePool();
        var to = TestKeys.New("to");
        var wrap = TestKeys.Wrap(to, "hi", 1_800_000_000);
        await using var rig = LocalRig.With(pool, ["wss://relay.example/"]);
        await using var client = await rig.ClientAsync();

        var reply = await client.PublishAsync(wrap, Dg.Phone.Receive.NpubCodec.FromHex(to.Pub), ["wss://relay.example"], LocalProtocol.Full, Ct);

        Assert.Single(reply!.Results!);
        Assert.Equal(["wss://relay.example"], pool.Published.Single());
    }

    private sealed class FlakyAcceptor(IpcUnixServer inner) : ILocalAcceptor
    {
        private int _calls;

        public ValueTask<Stream> AcceptAsync(CancellationToken ct) =>
            Interlocked.Increment(ref _calls) == 1 ? throw new IOException("boom") : inner.AcceptAsync(ct);

        public ValueTask DisposeAsync() => inner.DisposeAsync();
    }
}

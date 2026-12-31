using System.Net.Sockets;
using System.Text;
using Dg.Core.Plugins.Contract;
using Dg.Core.Transport.Framing;
using Dg.Core.Transport.Ipc;
using Dg.Phone.Local;
using Dg.Phone.Relay;
using Dg.Phone.Send;
using Dg.Phone.Send.Routes;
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
            await using var client = await LiveClient.ConnectAsync(root, Ct);

            Assert.NotNull(client);
            Assert.Single(logs, static line => line.Contains("accept failed"));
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
            FrameFlags.None,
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

        await raw.WriteAsync(FrameFlags.None, 6, Encoding.UTF8.GetBytes(json.ToString()), Ct);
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

        var reply = await client.PublishAsync(wrap, Dg.Phone.Receive.NpubCodec.FromHex(to.Pub), ["wss://relay.example"], LocalProtocol.Full, 10_000, Ct);

        Assert.Single(reply!.Results!);
        Assert.Equal(["wss://relay.example"], pool.Published.Single());
    }

    [Fact]
    public async Task Publish_RelaysThatGrowPastTheReplyLimit_IsRefusedAndNothingIsSent()
    {
        var pool = new FakePool();
        var to = TestKeys.New("to");
        var wrap = TestKeys.Wrap(to, "hi", 1_800_000_000);
        var gap = new string(' ', 15_000);
        await using var rig = LocalRig.With(pool);
        await using var client = await rig.ClientAsync();

        var reply = await client.PublishAsync(
            wrap,
            Dg.Phone.Receive.NpubCodec.FromHex(to.Pub),
            [.. Enumerable.Range(0, 8).Select(i => $"wss://relay.example/{i}{gap}end")],
            LocalProtocol.Full,
            10_000,
            Ct
        );

        Assert.Equal("bad-relays", reply?.Error);
        Assert.Empty(pool.Published);
    }

    [Theory]
    [InlineData(1_500, true)]
    [InlineData(600, false)]
    public async Task HandleAsync_RelayNearTheReplyLimit_LeavesRoomForTheLongestReason(int room, bool served)
    {
        var pool = new FakePool { Ack = (_, _) => ValueTask.FromResult(new PublishAck(false, new string('\u00e9', 300))) };
        var to = TestKeys.New("to");
        var wrap = TestKeys.Wrap(to, "hi", 1_800_000_000);
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();
        var handler = new PublishHandler(WrapRouter.Create(new RelayRoute(pool, db, () => [], TimeProvider.System)), () => [], () => 1_000);

        var reply = await handler.HandleAsync(
            new LocalRequest
            {
                Op = LocalProtocol.PublishOp,
                Event = wrap,
                To = Dg.Phone.Receive.NpubCodec.FromHex(to.Pub),
                Relays = [$"wss://relay.example/{new string('a', LocalProtocol.MaxFrameBytes - room)}"],
                Mode = LocalProtocol.Full,
            },
            Ct
        );

        Assert.Equal(served, reply.Ok);
        Assert.Equal(served, pool.Published.Any());
        Assert.InRange(LocalJson.Write(reply).Length, 1, LocalProtocol.MaxFrameBytes);
    }

    [Theory]
    [InlineData(0, true)]
    [InlineData(1, false)]
    public async Task WriteAsync_PayloadAtTheFrameLimit_WritesAllOrNothing(int over, bool written)
    {
        using var stream = new MemoryStream();
        await using var connection = new LocalConnection(stream);

        var fault = await Record.ExceptionAsync(async () =>
            await connection.WriteAsync(FrameFlags.None, 1, new byte[LocalProtocol.MaxFrameBytes + over], Ct)
        );

        Assert.Equal(written, fault is null);
        Assert.Equal(written, stream.Length > 0);
        if (!written)
            Assert.IsType<LocalFrameException>(fault);
    }

    [Theory]
    [InlineData(LocalProtocol.PublishOp, 87)]
    [InlineData(LocalProtocol.LinksOp, 5)]
    [InlineData(LocalProtocol.SubscribeOp, 5)]
    public async Task Client_ListenerThatNeverAnswersTheRequest_GivesUpAtTheLimit(string op, int seconds)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgw").FullName;
        try
        {
            await using var server = IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var time = new ManualTime();
            var connecting = LocalClient.ConnectAsync(root, time, Ct).AsTask();
            await using var served = await ServeHelloAsync(server);
            await using var client = (await connecting)!;
            var limit = TimeSpan.FromSeconds(seconds);

            var asking = AskAsync(client, op);
            var id = (await served.ReadAsync(Ct))!.Value.Header.RequestId;
            await served.WriteAsync(FrameFlags.Response, id + 1, LocalJson.Write(new LocalReply { Op = op, Ok = true }), Ct);
            await time.WaitForTimerAsync(limit);
            time.Advance(limit - TimeSpan.FromTicks(1));
            Assert.False(asking.IsCompleted);
            time.Advance(TimeSpan.FromTicks(1));

            Assert.False(await asking.WaitAsync(TimeSpan.FromSeconds(5), Ct));
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Theory]
    [InlineData(LocalProtocol.LinksOp)]
    [InlineData(LocalProtocol.SubscribeOp)]
    public async Task Client_RequestBehindAStalledPublish_GivesUpAtItsOwnLimit(string op)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgw").FullName;
        try
        {
            await using var server = IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var time = new ManualTime();
            var connecting = LocalClient.ConnectAsync(root, time, Ct).AsTask();
            await using var served = await ServeHelloAsync(server);
            await using var client = (await connecting)!;
            var publishing = AskAsync(client, LocalProtocol.PublishOp);
            var id = (await served.ReadAsync(Ct))!.Value.Header.RequestId;

            var queued = AskAsync(client, op);
            time.Advance(LocalProtocol.AnswerLimit);

            Assert.False(await queued.WaitAsync(TimeSpan.FromSeconds(5), Ct));
            Assert.False(publishing.IsCompleted);
            await served.WriteAsync(FrameFlags.Response, id, LocalJson.Write(new LocalReply { Op = LocalProtocol.PublishOp, Ok = true }), Ct);
            Assert.True(await publishing.WaitAsync(TimeSpan.FromSeconds(5), Ct));
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task Client_PublishThatWaitedInTheQueue_HasItsFullLimitAfterTheSend()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgw").FullName;
        try
        {
            await using var server = IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var time = new ManualTime();
            var connecting = LocalClient.ConnectAsync(root, time, Ct).AsTask();
            await using var served = await ServeHelloAsync(server);
            await using var client = (await connecting)!;
            var first = AskAsync(client, LocalProtocol.LinksOp);
            var firstId = (await served.ReadAsync(Ct))!.Value.Header.RequestId;
            var publishing = AskAsync(client, LocalProtocol.PublishOp);
            time.Advance(TimeSpan.FromSeconds(4));
            await served.WriteAsync(FrameFlags.Response, firstId, LocalJson.Write(LinksHandler.Handle(links: null)), Ct);
            Assert.True(await first.WaitAsync(TimeSpan.FromSeconds(5), Ct));

            var id = (await served.ReadAsync(Ct))!.Value.Header.RequestId;
            await time.WaitForTimerAsync(LocalProtocol.PublishLimit);
            time.Advance(LocalProtocol.PublishLimit - TimeSpan.FromTicks(1));
            await served.WriteAsync(FrameFlags.Response, id, LocalJson.Write(new LocalReply { Op = LocalProtocol.PublishOp, Ok = true }), Ct);

            Assert.True(await publishing.WaitAsync(TimeSpan.FromSeconds(5), Ct));
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task Subscribe_NoRowForLongerThanTheLimit_KeepsTheStreamOpen()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var time = new ManualTime();
        await using var rig = LocalRig.With(new FakePool());
        await using var client = await LiveClient.ConnectAsync(rig.Root, Ct, time);
        await using var rows = (await client.SubscribeAsync(Ct))!.GetAsyncEnumerator(Ct);

        var next = rows.MoveNextAsync().AsTask();
        time.Advance(TimeSpan.FromHours(1));
        rig.Db.AddMessage(LocalSocketTests.Row("late", null, null));

        Assert.True(await next.WaitAsync(TimeSpan.FromSeconds(5), Ct));
        Assert.Equal("late", rows.Current.Id);
    }

    [Fact]
    public async Task SubscribeAsync_ListenerRefuses_LeavesTheClientUsable()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgw").FullName;
        try
        {
            await using var server = IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var connecting = LocalClient.ConnectAsync(root, Ct).AsTask();
            await using var served = await ServeHelloAsync(server);
            await using var client = (await connecting)!;

            Assert.False(await AnsweredAsync(client, served, new LocalReply { Op = LocalProtocol.SubscribeOp, Ok = false, Error = "bad-op" }));

            Assert.True(await AnsweredAsync(client, served, LinksHandler.Handle(links: null)));
            Assert.True(await AnsweredAsync(client, served, SubscribeHandler.Ack()));
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    public static TheoryData<string, string> UnclearAnswers =>
        new MatrixTheoryData<string, string>(
            [LocalProtocol.PublishOp, LocalProtocol.LinksOp, LocalProtocol.SubscribeOp],
            ["no-answer", "other-operation", "not-json", "bad-header", "over-the-limit", "canceled"]
        );

    [Theory]
    [MemberData(nameof(UnclearAnswers))]
    public async Task Client_SentRequestWithoutAClearAnswer_ClosesTheConnection(string op, string answer)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgw").FullName;
        try
        {
            await using var server = IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var time = new ManualTime();
            using var stop = CancellationTokenSource.CreateLinkedTokenSource(Ct);
            var connecting = LocalClient.ConnectAsync(root, time, Ct).AsTask();
            var stream = await server.AcceptAsync(Ct);
            await using var served = await ServeHelloAsync(stream);
            await using var client = (await connecting)!;
            var asking = AskUntilAsync(client, op, stop.Token);
            var id = (await served.ReadAsync(Ct))!.Value.Header.RequestId;

            switch (answer)
            {
                case "no-answer":
                    var limit = op == LocalProtocol.PublishOp ? LocalProtocol.PublishLimit : LocalProtocol.AnswerLimit;
                    await time.WaitForTimerAsync(limit);
                    time.Advance(limit);
                    break;
                case "other-operation":
                    await served.WriteAsync(FrameFlags.Response, id, LocalJson.Write(new LocalReply { Op = "other", Ok = true }), Ct);
                    break;
                case "not-json":
                    await served.WriteAsync(FrameFlags.Response, id, "{"u8.ToArray(), Ct);
                    break;
                case "bad-header":
                    await stream.WriteAsync(Enumerable.Repeat((byte)0xFF, PluginProtocol.HeaderBytes).ToArray(), Ct);
                    break;
                case "over-the-limit":
                    using (var frame = FrameWriter.Encode(FrameEncoding.Json, FrameFlags.Response, id, new byte[LocalProtocol.MaxFrameBytes + 1]))
                        await stream.WriteAsync(frame.Memory[..PluginProtocol.HeaderBytes], Ct);
                    break;
                default:
                    await stop.CancelAsync();
                    break;
            }

            if (answer == "canceled")
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => asking);
            else
                Assert.False(await asking.WaitAsync(TimeSpan.FromSeconds(5), Ct));
            Assert.True(await IsClosedAsync(served));
            Assert.False(await AskAsync(client, LocalProtocol.PublishOp));
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task PublishAsync_RequestOverTheFrameLimit_SendsNothingAndLeavesTheClientUsable()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        await using var rig = LocalRig.With(new FakePool());
        await using var client = await rig.ClientAsync();
        var to = TestKeys.New("to");
        var wrap = TestKeys.Wrap(to, "hi", 1_800_000_000);

        var reply = await client.PublishAsync(wrap, new string('n', LocalProtocol.MaxFrameBytes), [], LocalProtocol.Full, 10_000, Ct);

        Assert.False(reply?.Ok);
        Assert.NotNull(await client.LinksAsync(Ct));
    }

    private static async Task<bool> AnsweredAsync(LocalClient client, LocalConnection served, LocalReply reply)
    {
        var asking = AskAsync(client, reply.Op);
        var id = (await served.ReadAsync(Ct).AsTask().WaitAsync(TimeSpan.FromSeconds(5), Ct))!.Value.Header.RequestId;
        await served.WriteAsync(FrameFlags.Response, id, LocalJson.Write(reply), Ct);
        return await asking.WaitAsync(TimeSpan.FromSeconds(5), Ct);
    }

    private static async Task<LocalConnection> ServeHelloAsync(IpcUnixServer server) => await ServeHelloAsync(await server.AcceptAsync(Ct));

    private static async Task<LocalConnection> ServeHelloAsync(Stream stream)
    {
        var served = new LocalConnection(stream);
        var hello = (await served.ReadAsync(Ct))!.Value;
        var reply = new LocalReply { Op = LocalProtocol.HelloOp, Ok = true, Protocol = LocalProtocol.Version };
        await served.WriteAsync(FrameFlags.Response, hello.Header.RequestId, LocalJson.Write(reply), Ct);
        return served;
    }

    private static async Task<bool> IsClosedAsync(LocalConnection served)
    {
        try
        {
            return await served.ReadAsync(Ct).AsTask().WaitAsync(TimeSpan.FromSeconds(5), Ct) is null;
        }
        catch (IOException e) when (e.InnerException is SocketException { SocketErrorCode: SocketError.ConnectionReset })
        {
            return true;
        }
    }

    private static Task<bool> AskAsync(LocalClient client, string op) => AskUntilAsync(client, op, Ct);

    private static async Task<bool> AskUntilAsync(LocalClient client, string op, CancellationToken ct)
    {
        var to = TestKeys.New("to");
        return op switch
        {
            LocalProtocol.PublishOp => await client.PublishAsync(
                TestKeys.Wrap(to, "hi", 1_800_000_000),
                Dg.Phone.Receive.NpubCodec.FromHex(to.Pub),
                [],
                LocalProtocol.Full,
                10_000,
                ct
            )
                is not null,
            LocalProtocol.LinksOp => await client.LinksAsync(ct) is not null,
            _ => await client.SubscribeAsync(ct) is not null,
        };
    }

    [Fact]
    public async Task WriteAsync_AfterAWriteThatWasInterrupted_IsRefusedAndSendsNothing()
    {
        var stream = new StallingStream();
        await using var connection = new LocalConnection(stream);
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        var first = connection.WriteAsync(FrameFlags.None, 1, "{}"u8.ToArray(), stop.Token).AsTask();
        await stop.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => first);
        stream.Stalls = false;

        await Assert.ThrowsAsync<LocalFrameException>(async () => await connection.WriteAsync(FrameFlags.None, 2, "{}"u8.ToArray(), Ct));

        Assert.Equal(1, stream.Writes);
    }

    private sealed class StallingStream : MemoryStream
    {
        public bool Stalls { get; set; } = true;

        public int Writes { get; private set; }

        public override async ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default)
        {
            Writes++;
            if (Stalls)
                await Task.Delay(Timeout.Infinite, cancellationToken);
        }
    }

    private sealed class FlakyAcceptor(IpcUnixServer inner) : ILocalAcceptor
    {
        private int _calls;

        public ValueTask<Stream> AcceptAsync(CancellationToken ct) =>
            Interlocked.Increment(ref _calls) == 1 ? throw new IOException("boom") : inner.AcceptAsync(ct);

        public ValueTask DisposeAsync() => inner.DisposeAsync();
    }
}

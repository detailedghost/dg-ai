using System.Net.Sockets;
using System.Runtime.Versioning;
using System.Text;
using Dg.Core.Plugins.Contract;
using Dg.Phone.Local;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Local;

public sealed class LocalSocketTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static (NostrEvent Wrap, string To) Wrap(string text = "secret words")
    {
        var to = TestKeys.New("to");
        return (TestKeys.Wrap(to, text, 1_800_000_000), NpubCodec.FromHex(to.Pub));
    }

    private static async Task<LocalReply?> PublishAsync(LocalClient client, NostrEvent value, string to, params string[] relays) =>
        await client.PublishAsync(value, to, relays, LocalProtocol.Full, Ct);

    [Fact]
    public async Task PublishAsync_ValidWrapAgainstFakeRelays_ReturnsTheSameResultsAsRelayPublisher()
    {
        await using var accepting = new FakeRelay();
        await using var rejecting = new FakeRelay { Ok = OkMode.Reject, RejectReason = "blocked: no" };
        var pool = new RelayPool(TimeProvider.System);
        var (wrap, to) = Wrap();
        await using var rig = LocalRig.With(pool, [accepting.Url]);
        await using var client = await rig.ClientAsync();

        var reply = await PublishAsync(client, wrap, to, rejecting.Url);
        var direct = await RelayPublisher.PublishAsync(
            new RelayPool(TimeProvider.System),
            [rejecting.Url, accepting.Url],
            wrap,
            null,
            TimeProvider.System,
            Ct
        );

        Assert.True(reply!.Ok);
        Assert.Equal("relay", reply.Via);
        Assert.Equal(
            direct.Results.Select(r => (r.Relay, r.Status.ToString().ToLowerInvariant(), r.Reason.Length == 0 ? null : r.Reason)),
            reply.Results!.Select(r => (r.Relay, r.Status, r.Reason))
        );
        Assert.Equal([wrap.Id!], accepting.PublishedIds.Distinct());
    }

    [Fact]
    public async Task PublishAsync_RunningListener_SendsOnItsOwnSocketsAndTheClientOpensNone()
    {
        await using var relay = new FakeRelay();
        var (wrap, to) = Wrap();
        await using var rig = LocalRig.With(new RelayPool(TimeProvider.System), [relay.Url]);
        await using var client = await rig.ClientAsync();

        var reply = await PublishAsync(client, wrap, to, relay.Url);

        Assert.True(reply!.Ok);
        Assert.Equal(1, relay.Accepted);
        Assert.Contains(wrap.Id!, relay.PublishedIds);
        Assert.Single(reply.Results!);
    }

    [Fact]
    public async Task PublishAsync_BadSignature_IsRefusedAndNothingIsSent()
    {
        var pool = new FakePool();
        var (wrap, to) = Wrap();
        var forged = wrap with { Sig = new string('0', 128) };
        await using var rig = LocalRig.With(pool);
        await using var client = await rig.ClientAsync();

        var reply = await PublishAsync(client, forged, to, "wss://relay.example");

        Assert.False(reply!.Ok);
        Assert.Equal("bad-signature", reply.Error);
        Assert.Empty(pool.Published);
    }

    [Fact]
    public async Task PublishAsync_TamperedContent_IsRefusedAndNothingIsSent()
    {
        var pool = new FakePool();
        var (wrap, to) = Wrap();
        await using var rig = LocalRig.With(pool);
        await using var client = await rig.ClientAsync();

        var reply = await PublishAsync(client, wrap with { Content = wrap.Content + "x" }, to, "wss://relay.example");

        Assert.Equal("bad-signature", reply!.Error);
        Assert.Empty(pool.Published);
    }

    [Fact]
    public async Task PublishAsync_KindOtherThan1059_IsRefusedAndNothingIsSent()
    {
        var pool = new FakePool();
        var (wrap, to) = Wrap();
        await using var rig = LocalRig.With(pool);
        await using var client = await rig.ClientAsync();

        var reply = await PublishAsync(client, wrap with { Kind = 1 }, to, "wss://relay.example");

        Assert.False(reply!.Ok);
        Assert.Equal("bad-kind", reply.Error);
        Assert.Empty(pool.Published);
    }

    [Fact]
    public async Task PublishAsync_WrapAddressedToSomeoneElse_IsRefusedAndNothingIsSent()
    {
        var pool = new FakePool();
        var (wrap, _) = Wrap();
        var (_, other) = Wrap();
        await using var rig = LocalRig.With(pool);
        await using var client = await rig.ClientAsync();

        var reply = await PublishAsync(client, wrap, other, "wss://relay.example");

        Assert.False(reply!.Ok);
        Assert.Equal("bad-recipient", reply.Error);
        Assert.Empty(pool.Published);
    }

    [Fact]
    public async Task HandleAsync_ConfiguredConfirmWindow_ReachesThePool()
    {
        var pool = new FakePool();
        var (wrap, to) = Wrap();
        var handler = new PublishHandler(pool, () => [], () => 30_000, TimeProvider.System);

        var reply = await handler.HandleAsync(
            new LocalRequest { Op = LocalProtocol.PublishOp, Event = wrap, To = to, Relays = ["wss://relay.example"], Mode = LocalProtocol.Full },
            Ct
        );

        Assert.True(reply.Ok);
        Assert.Equal([TimeSpan.FromSeconds(30)], pool.Confirms.ToArray());
    }

    [Theory]
    [InlineData("not-an-npub", "wss://relay.example", "full", "bad-recipient")]
    [InlineData("npub", "ws://relay.example", "full", "bad-relays")]
    [InlineData("npub", "wss://relay.example", "never", "bad-mode")]
    public async Task PublishAsync_BadInput_IsRefusedAndNothingIsSent(string to, string relay, string mode, string error)
    {
        var pool = new FakePool();
        var (wrap, npub) = Wrap();
        await using var rig = LocalRig.With(pool);
        await using var client = await rig.ClientAsync();

        var reply = await client.PublishAsync(wrap, to == "npub" ? npub : to, [relay], mode, Ct);

        Assert.Equal(error, reply!.Error);
        Assert.Empty(pool.Published);
    }

    [Fact]
    public async Task PublishAsync_FirstOkMode_IsRefusedBecauseOnlyTheFullWaitIsServed()
    {
        var pool = new FakePool();
        var (wrap, to) = Wrap();
        await using var rig = LocalRig.With(pool, ["wss://own.example"]);
        await using var client = await rig.ClientAsync();

        var reply = await client.PublishAsync(wrap, to, ["wss://card.example"], "first-ok", Ct);

        Assert.Equal("bad-mode", reply!.Error);
        Assert.Empty(pool.Published);
    }

    [Theory]
    [InlineData(10)]
    [InlineData(16)]
    public async Task PublishAsync_CardAndOwnRelaysOverTen_SendsToTenAndKeepsOneOfEach(int cards)
    {
        var pool = new FakePool();
        var (wrap, to) = Wrap();
        string[] card = [.. Enumerable.Range(0, cards).Select(i => $"wss://card{i}.example")];
        await using var rig = LocalRig.With(pool, [card[0], "wss://own0.example", "wss://own1.example"]);
        await using var client = await rig.ClientAsync();

        var reply = await PublishAsync(client, wrap, to, card);

        string[] expected = [card[0], "wss://own0.example", .. card[1..9]];
        Assert.Equal(expected, pool.Published.Single());
        Assert.Equal(expected, reply!.Results!.Select(r => r.Relay));
    }

    [Fact]
    public async Task PublishAsync_MoreThanSixteenRelays_IsRefused()
    {
        var pool = new FakePool();
        var (wrap, to) = Wrap();
        await using var rig = LocalRig.With(pool);
        await using var client = await rig.ClientAsync();

        var reply = await PublishAsync(client, wrap, to, [.. Enumerable.Range(0, 17).Select(i => $"wss://r{i}.example")]);

        Assert.Equal("bad-relays", reply!.Error);
        Assert.Empty(pool.Published);
    }

    [Fact]
    public async Task PublishAsync_FifthRequestAtOnce_IsAnsweredBusyWhileTheFourAreServed()
    {
        var gate = new TaskCompletionSource();
        var pool = new FakePool
        {
            Ack = async (_, _) =>
            {
                await gate.Task;
                return new PublishAck(true);
            },
        };
        var (wrap, to) = Wrap();
        await using var rig = LocalRig.With(pool);
        await using var raw = await rig.RawAsync();
        for (uint id = 10; id < 15; id++)
        {
            await LocalRig.SendAsync(
                raw,
                id,
                new LocalRequest
                {
                    Op = LocalProtocol.PublishOp,
                    Event = wrap,
                    To = to,
                    Relays = ["wss://relay.example"],
                    Mode = LocalProtocol.Full,
                }
            );
        }

        var busy = LocalJson.ReadReply((await raw.ReadAsync(Ct))!.Value.Payload)!;
        gate.SetResult();
        List<LocalReply> rest = [];
        for (var i = 0; i < 4; i++)
            rest.Add(LocalJson.ReadReply((await raw.ReadAsync(Ct))!.Value.Payload)!);

        Assert.Equal("busy", busy.Error);
        Assert.All(rest, r => Assert.True(r.Ok));
    }

    [Fact]
    public async Task Subscribe_RowsTheListenerInserts_GiveOneFrameEach()
    {
        await using var rig = LocalRig.With(new FakePool());
        await using var client = await rig.ClientAsync();
        var rows = (await client.SubscribeAsync(Ct))!.GetAsyncEnumerator(Ct);

        rig.Db.AddMessage(Row("m1", "ext-a", "peer-a"));
        rig.Db.AddMessage(Row("m2", null, null));

        Assert.True(await rows.MoveNextAsync());
        Assert.Equal(new MessageInserted("m1", "ext-a", "peer-a"), rows.Current);
        Assert.True(await rows.MoveNextAsync());
        Assert.Equal(new MessageInserted("m2", null, null), rows.Current);
    }

    [Fact]
    public async Task Subscribe_RowThatInsertOrIgnoreSkips_GivesNoFrame()
    {
        await using var rig = LocalRig.With(new FakePool());
        await using var client = await rig.ClientAsync();
        var rows = (await client.SubscribeAsync(Ct))!.GetAsyncEnumerator(Ct);

        rig.Db.AddMessage(Row("dup", "first", null));
        rig.Db.AddMessage(Row("dup", "second", null));
        rig.Db.AddMessage(Row("next", null, null));

        Assert.True(await rows.MoveNextAsync());
        Assert.Equal("dup", rows.Current.Id);
        Assert.Equal("first", rows.Current.Ext);
        Assert.True(await rows.MoveNextAsync());
        Assert.Equal("next", rows.Current.Id);
    }

    [Fact]
    public async Task Subscribe_InsertInsideATransaction_ArrivesOnlyAfterTheCommit()
    {
        await using var rig = LocalRig.With(new FakePool());
        await using var client = await rig.ClientAsync();
        var rows = (await client.SubscribeAsync(Ct))!.GetAsyncEnumerator(Ct);
        var seenInside = new List<MessageInserted>();
        rig.Db.MessageCommitted += seenInside.Add;

        rig.Db.Transaction(() =>
        {
            rig.Db.AddMessage(Row("tx", null, null));
            Assert.Empty(seenInside);
        });

        Assert.True(await rows.MoveNextAsync());
        Assert.Equal("tx", rows.Current.Id);
    }

    [Fact]
    public async Task Subscribe_RolledBackInsert_GivesNoFrame()
    {
        await using var rig = LocalRig.With(new FakePool());
        await using var client = await rig.ClientAsync();
        var rows = (await client.SubscribeAsync(Ct))!.GetAsyncEnumerator(Ct);

        Assert.Throws<InvalidOperationException>(() =>
            rig.Db.Transaction(() =>
            {
                rig.Db.AddMessage(Row("gone", null, null));
                throw new InvalidOperationException();
            })
        );
        rig.Db.AddMessage(Row("kept", null, null));

        Assert.True(await rows.MoveNextAsync());
        Assert.Equal("kept", rows.Current.Id);
    }

    [Fact]
    public async Task Subscribe_FrameBytes_DoNotHoldTheMessageText()
    {
        await using var rig = LocalRig.With(new FakePool());
        await using var raw = await rig.RawAsync();
        await LocalRig.SendAsync(raw, 2, new LocalRequest { Op = LocalProtocol.SubscribeOp });
        await raw.ReadAsync(Ct);

        rig.Db.AddMessage(Row("m1", "ext-a", "peer-a") with { Text = "the launch code is swordfish" });
        var frame = (await raw.ReadAsync(Ct))!.Value;

        var text = Encoding.UTF8.GetString(frame.Payload);
        Assert.DoesNotContain("swordfish", text);
        Assert.DoesNotContain("launch", text);
        Assert.Equal((FrameFlags.Event), frame.Header.Flags);
        Assert.Contains("\"id\":\"m1\"", text);
    }

    [Fact]
    public async Task LinksAsync_OnASubscribedClient_ReturnsNullInsteadOfStealingARow()
    {
        await using var rig = LocalRig.With(new FakePool());
        await using var client = await rig.ClientAsync();
        Assert.NotNull(await client.SubscribeAsync(Ct));

        Assert.Null(await client.LinksAsync(Ct));
        Assert.Null(await client.SubscribeAsync(Ct));
    }

    [Fact]
    public async Task Links_InThisSlice_IsEmpty()
    {
        await using var rig = LocalRig.With(new FakePool());
        await using var client = await rig.ClientAsync();

        Assert.Empty((await client.LinksAsync(Ct))!);
    }

    [Fact]
    public async Task Connect_ThirtyThirdClient_IsRefusedAndTheNextOneFitsAfterACloses()
    {
        await using var rig = LocalRig.With(new FakePool());
        List<LocalClient> clients = [];
        for (var i = 0; i < LocalProtocol.MaxClients; i++)
            clients.Add(await rig.ClientAsync());

        var extra = await LocalClient.ConnectAsync(rig.Root, Ct);
        await clients[0].DisposeAsync();
        LocalClient? again = null;
        for (var i = 0; i < 100 && again is null; i++)
        {
            again = await LocalClient.ConnectAsync(rig.Root, Ct);
            if (again is null)
                await Task.Delay(20, Ct);
        }

        Assert.Null(extra);
        Assert.NotNull(again);
        foreach (var client in clients.Skip(1))
            await client.DisposeAsync();
        await again.DisposeAsync();
    }

    [Fact]
    public async Task Frame_Of300KiB_ClosesThatClientOnly()
    {
        await using var rig = LocalRig.With(new FakePool());
        await using var healthy = await rig.ClientAsync();
        using var socket = await HelloSocketAsync(rig);

        try
        {
            await SendRequestAsync(socket, 9, new LocalRequest { Op = LocalProtocol.LinksOp, To = new string('a', 300 * 1024) });
        }
        catch (SocketException) { }

        Assert.True(await ClosesAsync(socket));
        Assert.Empty((await healthy.LinksAsync(Ct))!);
    }

    [Fact]
    public async Task Frame_JustUnderTheLimit_IsServed()
    {
        await using var rig = LocalRig.With(new FakePool());
        await using var raw = await rig.RawAsync();

        await LocalRig.SendAsync(raw, 9, new LocalRequest { Op = LocalProtocol.LinksOp, To = new string('a', 200 * 1024) });

        Assert.True(LocalJson.ReadReply((await raw.ReadAsync(Ct))!.Value.Payload)!.Ok);
    }

    [Fact]
    public async Task Hello_OtherProtocolNumber_IsAnsweredNotOkAndClosed()
    {
        await using var rig = LocalRig.With(new FakePool());
        await using var raw = await rig.RawAsync(hello: false);

        await LocalRig.SendAsync(raw, 1, new LocalRequest { Op = LocalProtocol.HelloOp, Protocol = 2 });
        var reply = LocalJson.ReadReply((await raw.ReadAsync(Ct))!.Value.Payload)!;

        Assert.False(reply.Ok);
        Assert.Equal(1, reply.Protocol);
        Assert.Null(await raw.ReadAsync(Ct));
    }

    [Fact]
    public async Task Request_BeforeHello_ClosesTheClientWithoutServingIt()
    {
        var pool = new FakePool();
        var (wrap, to) = Wrap();
        await using var rig = LocalRig.With(pool);
        await using var raw = await rig.RawAsync(hello: false);

        await LocalRig.SendAsync(
            raw,
            1,
            new LocalRequest { Op = LocalProtocol.PublishOp, Event = wrap, To = to, Relays = ["wss://relay.example"], Mode = "full" }
        );
        var reply = LocalJson.ReadReply((await raw.ReadAsync(Ct))!.Value.Payload)!;

        Assert.False(reply.Ok);
        Assert.Empty(pool.Published);
    }

    [Theory]
    [InlineData(FrameEncoding.Json, FrameFlags.Response)]
    [InlineData(FrameEncoding.Json, FrameFlags.Error)]
    [InlineData(FrameEncoding.Json, FrameFlags.Event)]
    [InlineData(FrameEncoding.MessagePack, FrameFlags.None)]
    public async Task Request_FrameThatIsNotAJsonRequest_IsRefusedAndNothingIsSent(FrameEncoding encoding, FrameFlags flags)
    {
        var pool = new FakePool();
        var (wrap, to) = Wrap();
        await using var rig = LocalRig.With(pool, ["wss://relay.example"]);
        await using var stream = await LocalEndpoint.ConnectAsync(rig.Root, Ct);
        await using var raw = new LocalConnection(stream);
        await LocalRig.SendAsync(raw, 1, new LocalRequest { Op = LocalProtocol.HelloOp, Protocol = 1 });
        await raw.ReadAsync(Ct);
        var publish = new LocalRequest { Op = LocalProtocol.PublishOp, Event = wrap, To = to, Relays = [], Mode = LocalProtocol.Full };

        using (var frame = Dg.Core.Transport.Framing.FrameWriter.Encode(encoding, flags, 7, LocalJson.Write(publish)))
            await stream.WriteAsync(frame.Memory, Ct);
        var reply = await raw.ReadAsync(Ct);

        Assert.Equal("bad-request", LocalJson.ReadReply(reply!.Value.Payload)!.Error);
        Assert.Null(await raw.ReadAsync(Ct));
        Assert.Empty(pool.Published);
    }

    [Theory]
    [InlineData(FrameEncoding.Json, FrameFlags.Response)]
    [InlineData(FrameEncoding.MessagePack, FrameFlags.None)]
    public async Task Hello_FrameThatIsNotAJsonRequest_ClosesTheClient(FrameEncoding encoding, FrameFlags flags)
    {
        await using var rig = LocalRig.With(new FakePool());
        await using var stream = await LocalEndpoint.ConnectAsync(rig.Root, Ct);
        await using var raw = new LocalConnection(stream);

        using (var frame = Dg.Core.Transport.Framing.FrameWriter.Encode(encoding, flags, 1, LocalJson.Write(new LocalRequest { Op = LocalProtocol.HelloOp, Protocol = 1 })))
            await stream.WriteAsync(frame.Memory, Ct);

        Assert.Null(await raw.ReadAsync(Ct));
    }

    private static async Task<bool> ClosesAsync(Socket client)
    {
        for (var i = 0; i < PluginProtocol.HeaderBytes - 1; i++)
        {
            try
            {
                await client.SendAsync(new byte[] { PluginProtocol.Version }, Ct);
            }
            catch (SocketException)
            {
                return true;
            }
            await Task.Delay(100, Ct);
        }
        return false;
    }

    private static async Task<Socket> HelloSocketAsync(LocalRig rig)
    {
        var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        await socket.ConnectAsync(new UnixDomainSocketEndPoint(rig.SocketPath), Ct);
        await SendRequestAsync(socket, 1, new LocalRequest { Op = LocalProtocol.HelloOp, Protocol = LocalProtocol.Version });
        await socket.ReceiveAsync(new byte[4096], Ct);
        return socket;
    }

    private static async Task SendRequestAsync(Socket socket, uint id, LocalRequest request)
    {
        using var frame = Dg.Core.Transport.Framing.FrameWriter.Encode(FrameEncoding.Json, FrameFlags.None, id, LocalJson.Write(request));
        await socket.SendAsync(frame.Memory, Ct);
    }

    [Fact]
    public async Task Subscribe_PeerThatStopsReading_IsClosedAtTheNextRow()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "a receive shutdown fails the peer write on Linux");
        await using var rig = LocalRig.With(new FakePool());
        using var socket = await HelloSocketAsync(rig);
        await SendRequestAsync(socket, 2, new LocalRequest { Op = LocalProtocol.SubscribeOp });
        await socket.ReceiveAsync(new byte[4096], Ct);
        socket.Shutdown(SocketShutdown.Receive);

        rig.Db.AddMessage(Row("row-1", null, null));

        Assert.True(await ClosesAsync(socket));
    }

    [Fact]
    public async Task Publish_PeerThatStopsReading_IsClosedWhenTheReplyFails()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "a receive shutdown fails the peer write on Linux");
        var (wrap, to) = Wrap();
        await using var rig = LocalRig.With(new FakePool(), ["wss://own.example"]);
        using var socket = await HelloSocketAsync(rig);
        socket.Shutdown(SocketShutdown.Receive);

        await SendRequestAsync(socket, 2, new LocalRequest { Op = LocalProtocol.PublishOp, Event = wrap, To = to, Relays = [], Mode = LocalProtocol.Full });

        Assert.True(await ClosesAsync(socket));
    }

    [Fact]
    public async Task Subscribe_HeldGroupNotice_GivesAFrame()
    {
        await using var rig = LocalRig.With(new FakePool());
        await using var client = await rig.ClientAsync();
        var rows = await client.SubscribeAsync(Ct);

        rig.Db.UpsertHeldNotice("1 held group");

        await using var reader = rows!.GetAsyncEnumerator(Ct);
        Assert.True(await reader.MoveNextAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(5), Ct));
        Assert.Equal("phone-held-threads", reader.Current.Id);
    }

    [Theory]
    [InlineData(LocalProtocol.HelloOp)]
    [InlineData(LocalProtocol.PublishOp)]
    [InlineData(LocalProtocol.SubscribeOp)]
    [InlineData(LocalProtocol.LinksOp)]
    public async Task Client_ReplyForAnotherOperation_IsNoAnswer(string wrong)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgo").FullName;
        try
        {
            await using var server = Dg.Core.Transport.Ipc.IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var serving = Task.Run(
                async () =>
                {
                    await using var served = new LocalConnection(await server.AcceptAsync(Ct));
                    while (await served.ReadAsync(Ct) is { } frame)
                    {
                        var op = LocalJson.ReadRequest(frame.Payload)!.Op;
                        var reply = new LocalReply { Op = op == wrong ? "other" : op, Ok = true, Protocol = LocalProtocol.Version };
                        await served.WriteAsync(FrameFlags.Response, frame.Header.RequestId, LocalJson.Write(reply), Ct);
                    }
                },
                Ct
            );
            await using (var client = await LocalClient.ConnectAsync(root, Ct))
            {
                Assert.Equal(wrong == LocalProtocol.HelloOp, client is null);
                if (client is not null)
                {
                    var (wrap, to) = Wrap();
                    Assert.Equal(wrong == LocalProtocol.PublishOp, await PublishAsync(client, wrap, to) is null);
                    Assert.Equal(wrong == LocalProtocol.LinksOp, await client.LinksAsync(Ct) is null);
                    Assert.Equal(wrong == LocalProtocol.SubscribeOp, await client.SubscribeAsync(Ct) is null);
                }
            }
            await serving;
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task Subscribe_RowFrameWithoutTheEventFlagOrWithAnotherId_IsSkippedByTheClient()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgr").FullName;
        try
        {
            await using var server = Dg.Core.Transport.Ipc.IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var connecting = LocalClient.ConnectAsync(root, Ct).AsTask();
            await using var served = new LocalConnection(await server.AcceptAsync(Ct));
            var hello = (await served.ReadAsync(Ct))!.Value;
            await served.WriteAsync(FrameFlags.Response, hello.Header.RequestId, LocalJson.Write(new LocalReply { Op = LocalProtocol.HelloOp, Ok = true, Protocol = LocalProtocol.Version }), Ct);
            await using var client = await connecting;
            var subscribing = client!.SubscribeAsync(Ct).AsTask();
            var id = (await served.ReadAsync(Ct))!.Value.Header.RequestId;
            await served.WriteAsync(FrameFlags.Response, id, LocalJson.Write(SubscribeHandler.Ack()), Ct);
            var rows = await subscribing;
            await served.WriteAsync(FrameFlags.Response, id, SubscribeHandler.Row(new MessageInserted("no-flag", null, null)), Ct);
            await served.WriteAsync(FrameFlags.Event, id + 1, SubscribeHandler.Row(new MessageInserted("other-id", null, null)), Ct);
            await served.WriteAsync(FrameFlags.Event, id, SubscribeHandler.Row(new MessageInserted("mine", null, null)), Ct);

            await using var reader = rows!.GetAsyncEnumerator(Ct);

            Assert.True(await reader.MoveNextAsync());
            Assert.Equal("mine", reader.Current.Id);
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task Request_MalformedJson_ClosesThatClientOnly()
    {
        await using var rig = LocalRig.With(new FakePool());
        await using var healthy = await rig.ClientAsync();
        await using var raw = await rig.RawAsync();

        await raw.WriteAsync(FrameFlags.None, 3, "{not json"u8.ToArray(), Ct);

        Assert.Equal("bad-request", LocalJson.ReadReply((await raw.ReadAsync(Ct))!.Value.Payload)!.Error);
        Assert.Null(await raw.ReadAsync(Ct));
        Assert.Empty((await healthy.LinksAsync(Ct))!);
    }

    [Fact]
    public async Task Request_UnknownOperation_IsAnsweredBadOp()
    {
        await using var rig = LocalRig.With(new FakePool());
        await using var raw = await rig.RawAsync();

        await LocalRig.SendAsync(raw, 4, new LocalRequest { Op = "delete-everything" });

        Assert.Equal("bad-op", LocalJson.ReadReply((await raw.ReadAsync(Ct))!.Value.Payload)!.Error);
    }

    [Fact]
    public async Task Start_PathTooLong_LogsOneLineAndBindsNothing()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix socket path limit");
        var parent = Directory.CreateTempSubdirectory("dgl").FullName;
        try
        {
            await using var rig = LocalRig.With(new FakePool(), root: Path.Combine(parent, new string('d', 130)));

            Assert.Null(rig.Server);
            Assert.Single(rig.Logs);
            Assert.Contains("too long", rig.Logs[0]);
            Assert.False(Directory.Exists(rig.Root));
            Assert.Null(await LocalClient.ConnectAsync(rig.Root, Ct));
        }
        finally
        {
            Directory.Delete(parent, true);
        }
    }

    [Fact]
    public async Task Connect_NoListener_ReturnsNull()
    {
        var root = Directory.CreateTempSubdirectory("dgl").FullName;
        try
        {
            Assert.Null(await LocalClient.ConnectAsync(root, Ct));
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public async Task Connect_SocketFileUnderATooLongRoot_ReturnsNull()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var parent = Directory.CreateTempSubdirectory("dgl").FullName;
        try
        {
            var root = Directory.CreateDirectory(Path.Combine(parent, new string('r', 120))).FullName;
            var path = LocalEndpoint.SocketPath(root);
            await File.WriteAllTextAsync(path, "", Ct);
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite);

            Assert.Null(await LocalClient.ConnectAsync(root, Ct));
        }
        finally
        {
            Directory.Delete(parent, true);
        }
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public async Task Server_SocketFile_IsPrivateAndRemovedOnDispose()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix socket modes");
        var rig = LocalRig.With(new FakePool());
        var path = rig.SocketPath;
        var mode = File.GetUnixFileMode(path);

        await rig.DisposeAsync();

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, mode);
        Assert.False(File.Exists(path));
    }

    internal static MessageWrite Row(string id, string? ext, string? peerExt) =>
        new(id, "in", 1_800_000_000, "npub1sender", "npub1sender", "hello", 0, Ext: ext, PeerExt: peerExt);
}

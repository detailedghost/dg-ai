using System.Security.Cryptography.X509Certificates;
using System.Text;
using Dg.Phone.Direct;
using Dg.Phone.Direct.Link;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Receive;
using Dg.Phone.Tests.Relay;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Direct;

public sealed class LinkReceiveTests : IDisposable
{
    private readonly Person _me = Person.New();
    private readonly Person _alice = Person.New();
    private readonly ReceiveRig _direct;
    private readonly ReceiveRig _relayed;
    private readonly ManualTime _linkTime = new();
    private readonly LinkSide _server;
    private readonly LinkSide _client;

    public LinkReceiveTests()
    {
        Assert.SkipUnless(DirectLinks.IsSupported, "no direct link on Windows");
        _direct = new ReceiveRig(me: _me);
        _relayed = new ReceiveRig(me: _me);
        Befriend(_direct);
        Befriend(_relayed);
        _server = new LinkSide(_linkTime, _direct.Pipeline, _direct.MeKey);
        _client = new LinkSide(_linkTime, new RecordingPipeline());
    }

    public void Dispose()
    {
        _client.Dispose();
        _server.Dispose();
        _direct.Dispose();
        _relayed.Dispose();
    }

    [Fact(Timeout = 60_000)]
    public async Task Receive_SameWrapByLinkAndByRelay_GivesTheSameRowAndNoSecondRow()
    {
        var wrap = Wraps.Chat(_alice, _me.Pub, "hello", ReceiveRig.Start);
        await using var relay = new FakeRelay();
        await using var pool = new RelayPool(TimeProvider.System);
        var arrived = 0;
        pool.Subscribe(
            [relay.Url],
            new RelayFilter { Kinds = [NostrKinds.GiftWrap] },
            value =>
            {
                _relayed.Live(value);
                Interlocked.Increment(ref arrived);
            }
        );
        relay.Push(wrap);
        await relay.WaitUntilAsync(() => Volatile.Read(ref arrived) == 1, "the relayed wrap");
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;

        var first = await client.SendAsync(wrap, TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        var rows = _direct.Rows("messages");
        var second = await client.SendAsync(wrap, TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        _direct.Live(wrap);

        Assert.True(first.Accepted);
        Assert.True(second.Accepted);
        Assert.Equal(wrap.Id, Assert.Single(rows)["id"]);
        Assert.Equivalent(_relayed.Rows("messages"), rows, strict: true);
        Assert.Equivalent(rows, _direct.Rows("messages"), strict: true);
    }

    [Theory(Timeout = 60_000)]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Receive_PhiSentAgain_IsAcceptedOnlyWhileItsRowIsKept(bool isRoom)
    {
        string[] phi = [NostrTags.Phi, "1"];
        var wrap = isRoom
            ? Wraps.Thread(_alice, _me.Pub, "sensitive", ReceiveRig.Start, "ops", [_me.Pub, _direct.Befriend("cara").Pub], phi)
            : Wraps.Chat(_alice, _me.Pub, "sensitive", ReceiveRig.Start, phi);
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;

        var first = await client.SendAsync(wrap, TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        var kept = await client.SendAsync(wrap, TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        _direct.Time.Seconds = ReceiveRig.Start + PhoneDb.PhiTtlSeconds + 1;
        var expired = await client.SendAsync(wrap, TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal([true, true, false], new[] { first, kept, expired }.Select(static ack => ack.Accepted));
        _direct.Db.PruneMessages();
        Assert.Empty(_direct.Texts());
    }

    [Fact(Timeout = 60_000)]
    public async Task Receive_KeptMessageSentAgain_IsAcceptedWithNoPruneOfOtherRows()
    {
        string[] phi = [NostrTags.Phi, "1"];
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;
        await client.SendAsync(Wraps.Chat(_alice, _me.Pub, "old", ReceiveRig.Start, phi), TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        _direct.Time.Seconds = ReceiveRig.Start + 10;
        var kept = Wraps.Chat(_alice, _me.Pub, "new", ReceiveRig.Start + 10, phi);
        await client.SendAsync(kept, TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        _direct.Time.Seconds = ReceiveRig.Start + PhoneDb.PhiTtlSeconds + 1;

        var again = await client.SendAsync(kept, TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.True(again.Accepted);
        Assert.Equal(2, _direct.Rows("messages").Count);
    }

    [Fact(Timeout = 60_000)]
    public async Task Receive_BadSignature_AnswersOkFalseAndAddsNoRow()
    {
        var wrap = Wraps.Chat(_alice, _me.Pub, "forged", ReceiveRig.Start) with
        {
            Sig = new string('0', 128),
        };
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;

        var ack = await client.SendAsync(wrap, TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.False(ack.Accepted);
        Assert.Empty(_direct.Rows("messages"));
    }

    [Fact(Timeout = 60_000)]
    public async Task Receive_StoreRejectsAnAdmittedWrap_AnswersOkFalseAndAddsNoRow()
    {
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;
        _direct.Live(Wraps.Chat(_alice, _me.Pub, "first", ReceiveRig.Start));
        PhoneDbHarness.Seed(_direct.Db, "DELETE FROM contacts");
        var late = Wraps.Chat(_alice, _me.Pub, "late", ReceiveRig.Start);

        var ack = await client.SendAsync(late, TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal(new PublishAck(false, "blocked: not admitted"), ack);
        Assert.Equal(["first"], _direct.Texts());
    }

    [Fact(Timeout = 60_000)]
    public async Task Receive_HeldThreadDroppedByThePendingCap_AnswersOkFalse()
    {
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;
        List<PublishAck> acks = [];

        foreach (var at in (int[])[10, 11, 12, 13, 14, 1])
        {
            _direct.Time.Seconds = ReceiveRig.Start + at;
            acks.Add(
                await client.SendAsync(
                    Wraps.Thread(
                        _alice,
                        _me.Pub,
                        $"held {at}",
                        ReceiveRig.Start + at,
                        $"s{at}",
                        [_me.Pub, Person.New().Pub]
                    ),
                    TimeSpan.FromSeconds(10),
                    TestContext.Current.CancellationToken
                )
            );
        }

        Assert.Equal([true, true, true, true, true, false], acks.Select(ack => ack.Accepted));
        Assert.Equal(5, _direct.Db.ListPending().Count);
    }

    [Fact(Timeout = 60_000)]
    public async Task Link_OpenAndUsed_LeavesTheCertificateKeyInNoPhoneFileAndNoLog()
    {
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await client.SendAsync(
            Wraps.Chat(_alice, _me.Pub, "hello", ReceiveRig.Start),
            TimeSpan.FromSeconds(10),
            TestContext.Current.CancellationToken
        );
        await client.DisposeAsync();
        await server.DisposeAsync();

        using var key = _server.Certificate.Certificate.GetECDsaPrivateKey()!;
        var secret = key.ExportParameters(includePrivateParameters: true).D!;
        var folder = Path.GetDirectoryName(_direct.Db.Connection.DataSource)!;
        var files = Directory.GetFiles(folder, "*", SearchOption.AllDirectories);

        Assert.NotEmpty(files);
        foreach (var file in files)
            AssertHoldsNo(secret, ReadShared(file));
        AssertHoldsNo(secret, Encoding.UTF8.GetBytes(string.Join('\n', _direct.Logs)));
        Assert.DoesNotContain(
            _server.Certificate.Fingerprint,
            string.Join('\n', _direct.Logs),
            StringComparison.OrdinalIgnoreCase
        );
    }

    private static byte[] ReadShared(string file)
    {
        using var stream = new FileStream(
            file,
            FileMode.Open,
            FileAccess.Read,
            FileShare.ReadWrite | FileShare.Delete
        );
        using var copy = new MemoryStream();
        stream.CopyTo(copy);
        return copy.ToArray();
    }

    private static void AssertHoldsNo(byte[] secret, byte[] data)
    {
        Assert.True(data.AsSpan().IndexOf(secret) < 0);
        var text = Encoding.Latin1.GetString(data);
        Assert.False(text.Contains(Convert.ToHexString(secret), StringComparison.OrdinalIgnoreCase));
        Assert.False(text.Contains("PRIVATE KEY", StringComparison.Ordinal));
    }

    private void Befriend(ReceiveRig rig)
    {
        PhoneStore.AddContact(
            rig.Db,
            new ContactRecord(
                _alice.Npub,
                "alice",
                [rig.Relay],
                "default",
                ReceiveRig.Start,
                "accept",
                null,
                null,
                null
            )
        );
        PhoneStore.BumpAdmissionEpoch(rig.Db);
    }
}

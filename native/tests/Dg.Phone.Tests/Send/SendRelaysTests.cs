using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Send;
using Dg.Phone.Store;
using Dg.Phone.Tests.Relay;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Send;

public sealed class SendRelaysTests
{
    public static TheoryData<int> Sets => SendFixtures.Indexes(SendFixtures.Canonical, "sets", "rows");

    public static TheoryData<int> InboxEvents => SendFixtures.Indexes(SendFixtures.Canonical, "inboxEvents");

    public static TheoryData<int> Lookups => SendFixtures.Indexes(SendFixtures.Lookup, "rows");

    [Fact]
    public void RecipientRelaySet_NineInboxRelaysAndTwoCardRelays_HoldsAllEleven()
    {
        var inbox = Enumerable.Range(0, 9).Select(static n => $"wss://inbox{n}.example").ToList();

        var theirs = SendRelays.RecipientRelaySet(inbox, ["wss://card1.example", "wss://card2.example"]);

        Assert.Contains("wss://card2.example", theirs);
        Assert.Equal(11, theirs.Count);
    }

    [Fact]
    public void Limits_MatchTheBunConstants()
    {
        Assert.Equal(10, SendRelays.MaxPublishRelays);
        Assert.Equal(10050, SendRelays.InboxKind);
        Assert.Equal(600, SendRelays.InboxCacheSeconds);
        Assert.Equal(TimeSpan.FromSeconds(2), SendRelays.InboxLookup);
    }

    [Fact]
    public void RelaysFromInboxEvent_CleartextLoopback_IsDropped()
    {
        var key = TestKeys.New("inbox-loopback");

        var actual = SendRelays.RelaysFromInboxEvent(SendFixtures.InboxList(key, 1, "ws://127.0.0.1:9", "wss://a.example"));

        Assert.Equal(["wss://a.example"], actual);
    }

    [Fact]
    public void RelayFilter_Authors_AreWrittenAndMatched()
    {
        var key = TestKeys.New("authors");
        var filter = new Dg.Phone.Relay.RelayFilter { Kinds = [10050], Authors = [key.Pub], Limit = 5 };

        Assert.Equal(
            $"{{\"kinds\":[10050],\"authors\":[\"{key.Pub}\"],\"limit\":5}}",
            System.Text.Encoding.UTF8.GetString(filter.ToJson())
        );
        Assert.True(filter.Matches(SendFixtures.InboxList(key, 1)));
        Assert.False(filter.Matches(SendFixtures.InboxList(TestKeys.New("other"), 1)));
    }

    [Theory]
    [MemberData(nameof(Sets))]
    public void PublishRelaySet_FixtureInput_GivesTheBunSetInTheBunOrder(int index)
    {
        var row = SendFixtures.At(SendFixtures.Canonical, index, "sets", "rows");

        var actual = SendRelays.PublishRelaySet(
            SendFixtures.Strings(row.GetProperty("inbox")),
            SendFixtures.Strings(row.GetProperty("card")),
            SendFixtures.Strings(row.GetProperty("own"))
        );

        Assert.Equal(SendFixtures.Strings(row.GetProperty("relays")), actual);
    }

    [Theory]
    [MemberData(nameof(InboxEvents))]
    public void RelaysFromInboxEvent_FixtureTags_GiveTheBunRelays(int index)
    {
        var row = SendFixtures.At(SendFixtures.Canonical, index, "inboxEvents");
        var value = new NostrEvent
        {
            Pubkey = new string('a', 64),
            CreatedAt = 1,
            Kind = 10050,
            Tags = Nostr.WrapFixtures.Tags(row.GetProperty("tags")),
            Content = "",
        };

        Assert.Equal(
            SendFixtures.Strings(row.GetProperty("relays")),
            SendRelays.RelaysFromInboxEvent(value)
        );
    }

    [Theory]
    [MemberData(nameof(Lookups))]
    public async Task LookupInboxAsync_FixtureCase_ReturnsTheBunRelaysAndLeavesTheBunCache(int index)
    {
        var row = SendFixtures.At(SendFixtures.Lookup, index, "rows");
        var seconds = PhoneFixtureNow();
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();
        if (row.GetProperty("cacheBefore").GetString() is { } before)
            db.SetJson("inbox_relays", before);
        var pool = new ScriptedPool(TimeProvider.System);
        foreach (var value in row.GetProperty("events").EnumerateArray())
            pool.Events.Add(SendFixtures.Event(value));
        if (row.GetProperty("pooled").ValueKind == System.Text.Json.JsonValueKind.String)
            pool.QueryMode = row.GetProperty("pooled").GetString();
        var pubkey = PubkeyOf(row.GetProperty("author").GetString()!);

        var actual = await SendRelays.LookupInboxAsync(
            pool,
            SendFixtures.Strings(row.GetProperty("relays")),
            pubkey,
            db,
            seconds,
            TimeSpan.FromMilliseconds(row.GetProperty("timeoutMs").GetInt64()),
            TimeProvider.System,
            TestContext.Current.CancellationToken
        );

        Assert.Equal(SendFixtures.Strings(row.GetProperty("result")), actual.Relays);
        Assert.Equal(row.GetProperty("current").GetBoolean(), actual.Current);
        Assert.Equal(row.GetProperty("queries").GetArrayLength(), pool.Queries.Count);
        foreach (var (query, relays, filter) in row.GetProperty("queries").EnumerateArray().Zip(pool.Queries, pool.Filters))
        {
            Assert.Equal(SendFixtures.Strings(query.GetProperty("relays")), relays);
            Assert.Equal([10050], filter.Kinds);
            Assert.Equal([pubkey], filter.Authors);
            Assert.Equal(5, filter.Limit);
        }
        Assert.Equal(row.GetProperty("cacheAfter").GetString(), db.GetJson("inbox_relays"));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task LookupInboxAsync_TwoListsWithTheSameTime_TakesTheLowestEventId(bool lowestFirst)
    {
        var recipient = TestKeys.New("lookup-tie");
        var first = SendFixtures.InboxList(recipient, 100, "wss://one.example");
        var second = SendFixtures.InboxList(recipient, 100, "wss://two.example");
        var (lowest, highest) = string.CompareOrdinal(first.Id, second.Id) < 0 ? (first, second) : (second, first);
        var pool = new ScriptedPool(TimeProvider.System);
        pool.Events.Add(lowestFirst ? lowest : highest);
        pool.Events.Add(lowestFirst ? highest : lowest);
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();

        var actual = await LookupAsync(pool, ["wss://relay.example"], recipient.Pub, db, PhoneFixtureNow());

        Assert.Equal(SendRelays.RelaysFromInboxEvent(lowest), actual);
    }

    [Fact]
    public async Task LookupInboxAsync_EveryRelayUnreachable_DoesNotCacheTheEmptyAnswer()
    {
        var dead = new FakeRelay();
        var deadUrl = dead.Url;
        await dead.DisposeAsync();
        await using var pool = new Dg.Phone.Relay.RelayPool(TimeProvider.System);
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();

        var actual = await SendRelays.LookupInboxAsync(
            pool,
            [deadUrl],
            new string('a', 64),
            db,
            PhoneFixtureNow(),
            TimeSpan.FromSeconds(2),
            TimeProvider.System,
            TestContext.Current.CancellationToken
        );

        Assert.Empty(actual.Relays);
        Assert.Null(db.GetJson("inbox_relays"));
    }

    [Theory]
    [InlineData(true, true, 600)]
    [InlineData(false, true, 60)]
    [InlineData(true, false, 60)]
    public async Task LookupInboxAsync_ListFromOneRelay_IsUsedAndKeptForAsLongAsTheAnswerIsComplete(
        bool otherAnswers,
        bool ends,
        long seconds
    )
    {
        var recipient = TestKeys.New("lookup-partial");
        await using var fast = new FakeRelay { StallEose = !ends };
        fast.Store(SendFixtures.InboxList(recipient, 100, "wss://inbox.example"));
        await using var other = new FakeRelay { StallEose = !otherAnswers };
        await using var pool = new Dg.Phone.Relay.RelayPool(TimeProvider.System);
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();
        var now = PhoneFixtureNow();

        var actual = await LookupAsync(pool, [fast.Url, other.Url], recipient.Pub, db, now);

        Assert.Equal(["wss://inbox.example"], actual);
        Assert.NotNull(db.ReadInboxRelayCache(recipient.Pub, now + seconds - 1, SendRelays.InboxCacheSeconds));
        Assert.Null(db.ReadInboxRelayCache(recipient.Pub, now + seconds, SendRelays.InboxCacheSeconds));
    }

    [Fact]
    public async Task LookupInboxAsync_OneRelayStallsWhileItConnects_UsesTheListOfTheOther()
    {
        var recipient = TestKeys.New("lookup-stalled-dial");
        await using var fast = new FakeRelay();
        fast.Store(SendFixtures.InboxList(recipient, 100, "wss://inbox.example"));
        var hold = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var stalled = new FakeRelay { HoldHandshake = hold };
        await using var pool = new Dg.Phone.Relay.RelayPool(TimeProvider.System);
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();

        try
        {
            Assert.Equal(
                ["wss://inbox.example"],
                await LookupAsync(pool, [fast.Url, stalled.Url], recipient.Pub, db, PhoneFixtureNow())
            );
        }
        finally
        {
            hold.TrySetResult();
        }
    }

    [Fact]
    public async Task LookupInboxAsync_OneRelayHasNoListAndAnotherIsDown_DoesNotCacheTheEmptyAnswer()
    {
        await using var empty = new FakeRelay();
        var dead = new FakeRelay();
        var deadUrl = dead.Url;
        await dead.DisposeAsync();
        await using var pool = new Dg.Phone.Relay.RelayPool(TimeProvider.System);
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();
        var pubkey = new string('a', 64);

        Assert.Empty(await LookupAsync(pool, [empty.Url, deadUrl], pubkey, db, PhoneFixtureNow()));

        Assert.Null(db.GetJson("inbox_relays"));
    }

    [Fact]
    public async Task LookupInboxAsync_ARelayUrlCannotBeDialed_UsesTheLastKnownList()
    {
        await using var empty = new FakeRelay();
        await using var pool = new Dg.Phone.Relay.RelayPool(TimeProvider.System);
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();
        var pubkey = new string('a', 64);
        var now = PhoneFixtureNow();
        db.WriteInboxRelayCache(pubkey, ["wss://last.example"], now - 86_400);

        Assert.Equal(["wss://last.example"], await LookupAsync(pool, [empty.Url, "wss://bad host"], pubkey, db, now));

        Assert.Null(db.ReadInboxRelayCache(pubkey, now, SendRelays.InboxCacheSeconds));
    }

    [Fact]
    public async Task LookupInboxAsync_NoRelayAnswers_UsesTheLastKnownList()
    {
        await using var silent = new FakeRelay { StallEose = true };
        await using var pool = new Dg.Phone.Relay.RelayPool(TimeProvider.System);
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();
        var pubkey = new string('a', 64);
        var now = PhoneFixtureNow();
        db.WriteInboxRelayCache(pubkey, ["wss://last.example"], now - 86_400);

        Assert.Equal(["wss://last.example"], await LookupAsync(pool, [silent.Url], pubkey, db, now));

        Assert.Null(db.ReadInboxRelayCache(pubkey, now, SendRelays.InboxCacheSeconds));
    }

    [Fact]
    public async Task OutgoingAsync_OutdatedListFillsTheLimit_KeepsEachCardAndOwnRelay()
    {
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();
        var pubkey = new string('a', 64);
        string[] last = [.. Enumerable.Range(0, 10).Select(index => $"wss://last{index}.example")];
        string[] card = ["wss://card.example", "wss://card2.example"];
        string[] own = ["wss://own.example", "wss://own2.example"];
        db.WriteInboxRelayCache(pubkey, last, TimeProvider.System.GetUtcNow().ToUnixTimeSeconds() - 86_400);

        var outgoing = await SendRelays.OutgoingAsync(
            new ScriptedPool(TimeProvider.System) { QueryMode = "partial" },
            db,
            card,
            own,
            pubkey,
            TimeSpan.FromSeconds(1),
            TimeProvider.System,
            TestContext.Current.CancellationToken
        );

        Assert.Equal(SendRelays.MaxPublishRelays, outgoing.Relays.Count);
        Assert.Equal([.. outgoing.Queried, .. last.Take(6)], outgoing.Relays);
        Assert.Equal(card, outgoing.Recipient);
    }

    [Theory]
    [InlineData(
        5,
        new[] { "wss://last.example", "wss://card.example", "wss://own.example" },
        new[] { "wss://last.example", "wss://card.example" }
    )]
    [InlineData(
        86_400,
        new[] { "wss://card.example", "wss://own.example", "wss://last.example" },
        new[] { "wss://card.example" }
    )]
    public async Task OutgoingAsync_NoRelayAnswers_OnlyACurrentListCountsAsReadByTheRecipient(
        long age,
        string[] relays,
        string[] recipient
    )
    {
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();
        var pubkey = new string('a', 64);
        db.WriteInboxRelayCache(pubkey, ["wss://last.example"], TimeProvider.System.GetUtcNow().ToUnixTimeSeconds() - age);

        var outgoing = await SendRelays.OutgoingAsync(
            new ScriptedPool(TimeProvider.System) { QueryMode = "partial" },
            db,
            ["wss://card.example"],
            ["wss://own.example"],
            pubkey,
            TimeSpan.FromSeconds(1),
            TimeProvider.System,
            TestContext.Current.CancellationToken
        );

        Assert.Equal(relays, outgoing.Relays);
        Assert.Equal(recipient, outgoing.Recipient);
    }

    [Theory]
    [InlineData("partial", false)]
    [InlineData("throw", false)]
    [InlineData(null, false)]
    [InlineData("partial", true)]
    public async Task OutgoingAsync_TheDatabaseFailsInTheLookup_StillUsesTheOtherRelays(string? mode, bool beforeTheLookup)
    {
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();
        void BreakSettings() => PhoneDbHarness.Execute(db.Connection, "ALTER TABLE settings RENAME TO settings_gone");
        var pool = new ScriptedPool(TimeProvider.System) { QueryMode = mode };
        if (beforeTheLookup)
            BreakSettings();
        else
            pool.OnQuery = BreakSettings;

        var outgoing = await SendRelays.OutgoingAsync(
            pool,
            db,
            ["wss://card.example"],
            ["wss://own.example"],
            new string('a', 64),
            TimeSpan.FromSeconds(1),
            TimeProvider.System,
            TestContext.Current.CancellationToken
        );

        Assert.Equal(["wss://card.example", "wss://own.example"], outgoing.Relays);
        Assert.Single(pool.Queries);
    }

    private static async Task<IReadOnlyList<string>> LookupAsync(
        IRelayPool pool,
        IReadOnlyList<string> relays,
        string pubkey,
        PhoneDb db,
        long now
    ) =>
        (
            await SendRelays.LookupInboxAsync(
                pool,
                relays,
                pubkey,
                db,
                now,
                TimeSpan.FromSeconds(5),
                TimeProvider.System,
                TestContext.Current.CancellationToken
            )
        ).Relays;

    private static long PhoneFixtureNow()
    {
        using var document = PhoneFixtures.Load(SendFixtures.Lookup);
        return document.RootElement.GetProperty("nowSeconds").GetInt64();
    }

    private static string PubkeyOf(string author) =>
        Convert.ToHexStringLower(
            Dg.Phone.Crypto.Schnorr.GetPublicKey(
                System.Security.Cryptography.SHA256.HashData(
                    System.Text.Encoding.UTF8.GetBytes($"phone:send:{author}")
                )
            )
        );
}

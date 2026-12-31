using System.Text;
using Dg.Core.Output;
using Dg.Daemon.Jobs;
using Dg.Daemon.Track;

namespace Dg.Daemon.Tests.Track;

public sealed class TrackCommandTests
{
    private static readonly DateTimeOffset Start = new(2026, 12, 21, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task AddListRemove_RoundTripsTheFeedAndMergesTheSameUrl()
    {
        using var harness = new Harness();

        Assert.Equal(
            0,
            await harness.Run("add", "https://example.com/rss", "--name", "Example", "--json")
        );
        Assert.Contains("\"id\":\"t1\"", harness.Out, StringComparison.Ordinal);
        Assert.Equal(
            0,
            await harness.Run(
                "add",
                "https://example.com/rss",
                "--to",
                "sentinel",
                "--every",
                "15m",
                "--json"
            )
        );
        Assert.Contains("\"added\":false", harness.Out, StringComparison.Ordinal);
        Assert.Equal("sentinel", harness.Jobs.Added.Single().Notify);
        Assert.Equal("15m", harness.Jobs.Added.Single().Every);
        Assert.Contains("--items", harness.Jobs.Added.Single().Argv);
        Assert.Contains("--state", harness.Jobs.Added.Single().Argv);
        Assert.Contains(Path.Combine(harness.Home, "state"), harness.Jobs.Added.Single().Argv);
        Assert.Equal(0, await harness.Run("list", "--json"));
        Assert.Contains("\"seen\":0", harness.Out, StringComparison.Ordinal);
        Assert.Contains("sentinel", harness.Out, StringComparison.Ordinal);
        Assert.Equal(0, await harness.Run("remove", "t1", "--json"));
        Assert.Contains("\"removed\":true", harness.Out, StringComparison.Ordinal);
        Assert.Equal(["track-t1"], harness.Jobs.Removed);
        Assert.Equal(0, await harness.Run("list"));
        Assert.Contains("no feeds", harness.Out, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Check_BaselinesThenDedupsRssAtomAndA304()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss"));
        Assert.Equal(0, await harness.Run("add", "https://example.com/atom"));
        harness.Http.Body = (url, _, _) =>
            url.AbsolutePath.EndsWith("/atom", StringComparison.Ordinal)
                ? Atom("urn:a", "Alpha")
                : Rss("urn:1", "One");

        Assert.Equal(0, await harness.Run("check", "--json"));
        Assert.Contains("\"id\":\"t1\"", harness.Out, StringComparison.Ordinal);
        Assert.Contains("\"id\":\"t2\"", harness.Out, StringComparison.Ordinal);
        Assert.Equal(2, harness.Out.Split("\"count\":1", StringSplitOptions.None).Length - 1);
        Assert.DoesNotContain("\"new\":[{", harness.Out, StringComparison.Ordinal);

        harness.Http.Body = (url, _, _) =>
            url.AbsolutePath.EndsWith("/atom", StringComparison.Ordinal)
                ? Atom("urn:a", "Alpha", "urn:b", "Beta")
                : Rss("urn:1", "One", "urn:2", "Two");
        harness.Now = Start.AddMinutes(6);
        Assert.Equal(0, await harness.Run("check", "t2", "--items"));
        var atom = FeedParse.ParseFeedLines(harness.Out);
        Assert.True(atom.IsOk, atom.Error);
        var atomItem = Assert.Single(atom.Value);
        Assert.Equal("urn:b", atomItem.Fingerprint);
        Assert.Equal(0, await harness.Run("check", "t1", "--items"));
        var parsed = FeedParse.ParseFeedLines(harness.Out);
        Assert.True(parsed.IsOk, parsed.Error);
        var item = Assert.Single(parsed.Value);
        Assert.Equal("urn:2", item.Fingerprint);
        Assert.Equal("Two", item.Title);
        Assert.Equal("https://example.com/two", item.Url);

        harness.Http.Body = (_, etag, modified) =>
        {
            Assert.Equal("\"v1\"", etag);
            Assert.Equal("Wed, 21 Dec 2026 00:00:00 GMT", modified);
            return new FeedResponse(
                304,
                new Uri("https://example.com/rss"),
                "\"v1\"",
                "Wed, 21 Dec 2026 00:00:00 GMT",
                null,
                null
            );
        };
        var calls = harness.Http.Calls;
        Assert.Equal(0, await harness.Run("check", "t1", "--items"));
        Assert.Equal(calls + 1, harness.Http.Calls);
        Assert.Equal("", harness.Err);
        Assert.Equal("", harness.Out);
        Assert.Equal(0, await harness.Run("list", "--json"));
        Assert.Contains("\"baselined\":true", harness.Out, StringComparison.Ordinal);
        Assert.Contains("\"failures\":0", harness.Out, StringComparison.Ordinal);
        Assert.Contains("\"seen\":2", harness.Out, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Check_MalformedFeedDoesNotClearSeenAndARepeatIsNotNew()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss"));
        harness.Http.Body = (_, _, _) => Rss("urn:1", "One");
        Assert.Equal(0, await harness.Run("check", "t1"));
        harness.Http.Body = (_, _, _) =>
            new FeedResponse(
                200,
                new Uri("https://example.com/rss"),
                null,
                null,
                Encoding.UTF8.GetBytes("<html>nope</html>"),
                null
            );
        Assert.Equal(0, await harness.Run("check", "t1", "--json"));
        Assert.Contains("not an RSS 2.0 or Atom feed", harness.Out, StringComparison.Ordinal);
        harness.Http.Body = (_, _, _) => Rss("urn:1", "One");
        var calls = harness.Http.Calls;
        Assert.Equal(0, await harness.Run("check", "t1", "--items"));
        Assert.Equal(calls + 1, harness.Http.Calls);
        Assert.Equal("", harness.Err);
        Assert.Equal("", harness.Out);
        Assert.Equal(0, await harness.Run("list", "--json"));
        Assert.Contains("\"seen\":1", harness.Out, StringComparison.Ordinal);
        Assert.Contains("\"failures\":0", harness.Out, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Check_SkipsAFeedThatIsNotDueUnlessForced()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss"));
        harness.Http.Body = (_, _, _) => Rss("urn:1", "One");
        Assert.Equal(0, await harness.Run("check"));
        Assert.Equal(1, harness.Http.Calls);
        Assert.Equal(0, await harness.Run("check"));
        Assert.Equal(1, harness.Http.Calls);
        Assert.Contains("not due", harness.Out, StringComparison.Ordinal);
        Assert.Equal(0, await harness.Run("check", "--force"));
        Assert.Equal(2, harness.Http.Calls);
    }

    [Fact]
    public async Task Check_DryRunWritesNothing()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss"));
        var before = File.ReadAllBytes(Path.Combine(harness.Home, "state", "track.json"));
        harness.Http.Body = (_, _, _) => Rss("urn:1", "One");

        Assert.Equal(0, await harness.Run("check", "--dry-run", "--json"));

        Assert.Contains("\"dry_run\":true", harness.Out, StringComparison.Ordinal);
        Assert.Contains("\"count\":1", harness.Out, StringComparison.Ordinal);
        Assert.Equal(1, harness.Http.Calls);
        Assert.Equal(before, File.ReadAllBytes(Path.Combine(harness.Home, "state", "track.json")));
    }

    [Fact]
    public async Task Check_StateDirectory_ReadsAndWritesThatTrackFile()
    {
        using var harness = new Harness();
        var state = Path.Combine(harness.Home, "other-state");

        Assert.Equal(0, await harness.Run("add", "https://example.com/rss", "--state", state));
        Assert.True(File.Exists(Path.Combine(state, "track.json")));
        Assert.False(File.Exists(Path.Combine(harness.Home, "state", "track.json")));
        harness.Http.Body = (_, _, _) => Rss("urn:1", "One");
        Assert.Equal(0, await harness.Run("check", "--state", state, "--json"));
        Assert.Contains("\"count\":1", harness.Out, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Add_AfterRemove_DoesNotReuseTheFeedId()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss"));
        Assert.Equal(0, await harness.Run("remove", "t1"));
        Assert.Equal(0, await harness.Run("add", "https://example.com/atom", "--json"));
        Assert.Contains("\"id\":\"t2\"", harness.Out, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Add_JobWriteFailure_ExitsOneAndDoesNotRecordTheJob()
    {
        using var harness = new Harness();
        harness.Jobs.AddResult = TrackJobOutcome.Failed("disk full");

        var code = await harness.Run(
            "add",
            "https://example.com/rss",
            "--to",
            "sentinel",
            "--json"
        );

        Assert.Equal(1, code);
        Assert.Contains("\"job_added\":false", harness.Out, StringComparison.Ordinal);
        Assert.Contains("disk full", harness.Err, StringComparison.Ordinal);
        Assert.Equal(0, await harness.Run("list", "--json"));
        Assert.Contains("\"id\":\"t1\"", harness.Out, StringComparison.Ordinal);
        Assert.DoesNotContain("\"job\":", harness.Out, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Remove_JobDeleteFailure_ExitsOneAndKeepsTheFeed()
    {
        using var harness = new Harness();
        Assert.Equal(
            0,
            await harness.Run("add", "https://example.com/rss", "--to", "sentinel")
        );
        harness.Jobs.RemoveResult = TrackJobOutcome.Failed("config locked");

        var code = await harness.Run("remove", "t1");

        Assert.Equal(1, code);
        Assert.Contains("config locked", harness.Err, StringComparison.Ordinal);
        Assert.Equal(0, await harness.Run("list"));
        Assert.Contains("t1", harness.Out, StringComparison.Ordinal);
        Assert.True(harness.Jobs.Stored.ContainsKey("track-t1"));
    }

    [Fact]
    public async Task Remove_MismatchedTo_LeavesTheJob()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss", "--to", "sentinel"));

        var code = await harness.Run("remove", "t1", "--to", "other");

        Assert.Equal(1, code);
        Assert.Contains("no subscriber other", harness.Err, StringComparison.Ordinal);
        Assert.Empty(harness.Jobs.Removed);
        Assert.True(harness.Jobs.Stored.ContainsKey("track-t1"));
        Assert.Equal(0, await harness.Run("list"));
        Assert.Contains("t1", harness.Out, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Add_Retime_RewritesTheJobAndKeepsEnabled()
    {
        using var harness = new Harness();
        Assert.Equal(
            0,
            await harness.Run("add", "https://example.com/rss", "--to", "sentinel", "--every", "5m")
        );
        harness.Jobs.Stored["track-t1"] = harness.Jobs.Stored["track-t1"] with { Enabled = true };

        Assert.Equal(0, await harness.Run("add", "https://example.com/rss", "--every", "15m"));

        Assert.Equal("15m", harness.Jobs.Stored["track-t1"].Every);
        Assert.True(harness.Jobs.Stored["track-t1"].Enabled);
        Assert.Equal(0, await harness.Run("list", "--json"));
        Assert.Contains("\"every_s\":900", harness.Out, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Add_RetimeDeleteFailure_KeepsThePreviousFeedAndJob()
    {
        using var harness = new Harness();
        Assert.Equal(
            0,
            await harness.Run("add", "https://example.com/rss", "--to", "sentinel", "--every", "5m")
        );
        harness.Jobs.RemoveResult = TrackJobOutcome.Failed("config locked");

        var code = await harness.Run("add", "https://example.com/rss", "--every", "15m");

        Assert.Equal(1, code);
        Assert.Contains("config locked", harness.Err, StringComparison.Ordinal);
        Assert.Equal("5m", harness.Jobs.Stored["track-t1"].Every);
        Assert.Equal(0, await harness.Run("list", "--json"));
        Assert.Contains("\"every_s\":300", harness.Out, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Add_RetimeWriteFailure_RestoresThePreviousJob()
    {
        using var harness = new Harness();
        Assert.Equal(
            0,
            await harness.Run("add", "https://example.com/rss", "--to", "sentinel", "--every", "5m")
        );
        harness.Jobs.FailAdds = 1;

        var code = await harness.Run("add", "https://example.com/rss", "--every", "15m");

        Assert.Equal(1, code);
        Assert.Contains("disk full", harness.Err, StringComparison.Ordinal);
        Assert.Equal("5m", harness.Jobs.Stored["track-t1"].Every);
        Assert.Equal("sentinel", harness.Jobs.Stored["track-t1"].Notify);
        Assert.Equal(0, await harness.Run("list", "--json"));
        Assert.Contains("\"every_s\":300", harness.Out, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Add_RetimeRollbackFailure_LeavesThePreviousFeed()
    {
        using var harness = new Harness();
        Assert.Equal(
            0,
            await harness.Run("add", "https://example.com/rss", "--to", "sentinel", "--every", "5m")
        );
        harness.Jobs.FailAdds = 2;

        var code = await harness.Run("add", "https://example.com/rss", "--every", "15m");

        Assert.Equal(1, code);
        Assert.Contains("not restored", harness.Err, StringComparison.Ordinal);
        Assert.False(harness.Jobs.Stored.ContainsKey("track-t1"));
        Assert.Equal(0, await harness.Run("list", "--json"));
        Assert.Contains("\"every_s\":300", harness.Out, StringComparison.Ordinal);
        Assert.DoesNotContain("\"job\":", harness.Out, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Add_StoreWriteFailure_RemovesTheNewJob()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss"));
        using var blocked = FailNextWrite();

        var code = await harness.Run("add", "https://example.com/atom", "--to", "sentinel");

        Assert.Equal(1, code);
        Assert.Contains("cannot write track.json", harness.Err, StringComparison.Ordinal);
        Assert.False(harness.Jobs.Stored.ContainsKey("track-t2"));
    }

    [Fact]
    public async Task Add_RetimeStoreWriteFailure_RestoresThePreviousJob()
    {
        using var harness = new Harness();
        Assert.Equal(
            0,
            await harness.Run("add", "https://example.com/rss", "--to", "sentinel", "--every", "5m")
        );
        using var blocked = FailNextWrite();

        var code = await harness.Run("add", "https://example.com/rss", "--every", "15m");

        Assert.Equal(1, code);
        Assert.Contains("cannot write track.json", harness.Err, StringComparison.Ordinal);
        Assert.Equal("5m", harness.Jobs.Stored["track-t1"].Every);
    }

    [Fact]
    public async Task Remove_StoreWriteFailure_RestoresTheJob()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss", "--to", "sentinel"));
        using var blocked = FailNextWrite();

        var code = await harness.Run("remove", "t1");

        Assert.Equal(1, code);
        Assert.Contains("cannot write track.json", harness.Err, StringComparison.Ordinal);
        Assert.True(harness.Jobs.Stored.ContainsKey("track-t1"));
    }

    [Fact]
    public async Task Check_NewestFirstFeedPastTheSeenCap_DoesNotReplayDroppedIds()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss"));
        harness.Http.Body = (_, _, _) => RssMany(TrackLimits.SeenCap + 1);
        Assert.Equal(0, await harness.Run("check", "t1"));
        Assert.Equal(0, await harness.Run("list", "--json"));
        Assert.Contains(
            "\"seen\":" + (TrackLimits.SeenCap + 1),
            harness.Out,
            StringComparison.Ordinal
        );
        harness.Now = Start.AddMinutes(6);
        var calls = harness.Http.Calls;

        Assert.Equal(0, await harness.Run("check", "t1", "--items"));

        Assert.Equal(calls + 1, harness.Http.Calls);
        Assert.Equal("", harness.Err);
        Assert.Equal("", harness.Out);
    }

    [Fact]
    public async Task List_EmptyState_ExitsOne()
    {
        using var harness = new Harness();

        var code = await harness.Run("list", "--state=");

        Assert.Equal(1, code);
        Assert.Contains("--state needs a value", harness.Err, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Check_SecondCheck_ExitsTwoAndTheFirstStillPrintsNewItems()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss"));
        harness.Http.Body = (_, _, _) => Rss("urn:1", "One");
        Assert.Equal(0, await harness.Run("check", "t1"));
        harness.Now = Start.AddMinutes(6);
        harness.Http.Body = (_, _, _) => Rss("urn:1", "One", "urn:2", "Two");
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        harness.Http.Hold = async () =>
        {
            entered.TrySetResult();
            await release.Task.ConfigureAwait(false);
        };

        var first = harness.RunFresh("check", "t1", "--items");
        await entered.Task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        var second = await harness.RunFresh("check", "t1", "--items");
        release.TrySetResult();
        var firstResult = await first;

        Assert.Equal(2, second.Code);
        Assert.Contains("another check is running", second.Err, StringComparison.Ordinal);
        Assert.Equal(0, firstResult.Code);
        Assert.Contains("urn:2", firstResult.Out, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Remove_CallbackCancel_RestoresTheJob()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss", "--to", "sentinel"));
        using var cancel = new CancellationTokenSource();
        harness.Jobs.CancelAfterRemove = cancel;

        var code = await harness.Run(cancel.Token, "remove", "t1");

        Assert.Equal(1, code);
        Assert.True(harness.Jobs.Stored.ContainsKey("track-t1"));
        Assert.Equal(0, await harness.Run("list"));
        Assert.Contains("t1", harness.Out, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Remove_StoreWriteFailureAndFailedRestore_ReportsTheRollback()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss", "--to", "sentinel"));
        using var blocked = FailNextWrite();
        harness.Jobs.FailAdds = 1;

        var code = await harness.Run("remove", "t1");

        Assert.Equal(1, code);
        Assert.Contains("cannot write track.json", harness.Err, StringComparison.Ordinal);
        Assert.Contains("rollback failed", harness.Err, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Add_RetimeRestoreFailure_ClearsTheMissingJob()
    {
        using var harness = new Harness();
        Assert.Equal(
            0,
            await harness.Run("add", "https://example.com/rss", "--to", "sentinel", "--every", "5m")
        );
        harness.Jobs.FailAdds = 2;

        var code = await harness.Run("add", "https://example.com/rss", "--every", "15m");

        Assert.Equal(1, code);
        Assert.Contains("not restored", harness.Err, StringComparison.Ordinal);
        Assert.Equal(0, await harness.Run("list", "--json"));
        Assert.DoesNotContain("\"job\":", harness.Out, StringComparison.Ordinal);
        Assert.Contains("\"every_s\":300", harness.Out, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("add", "http://example.com/rss")]
    [InlineData("add", "https://example.com/rss", "--every", "4m")]
    [InlineData("remove", "missing")]
    public async Task UsageAndUnknownFeed_ExitOne(params string[] args)
    {
        using var harness = new Harness();
        if (args[0] == "remove")
            Assert.Equal(0, await harness.Run("add", "https://example.com/rss"));

        var code = await harness.Run(args);

        Assert.Equal(1, code);
        Assert.Contains("dg track:", harness.Err, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Check_LockHeld_ExitsTwo()
    {
        using var harness = new Harness();
        var directory = Path.Combine(harness.Home, "state");
        Directory.CreateDirectory(directory);
        await using var held = new FileStream(
            Path.Combine(directory, "track.lock"),
            FileMode.OpenOrCreate,
            FileAccess.ReadWrite,
            FileShare.None
        );

        var code = await harness.Run("check");

        Assert.Equal(2, code);
        Assert.Contains("another check is running", harness.Err, StringComparison.Ordinal);
    }

    [Fact]
    public async Task List_NewerStateVersion_ExitsOneAndLeavesTheFile()
    {
        using var harness = new Harness();
        var directory = Path.Combine(harness.Home, "state");
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, "track.json");
        await File.WriteAllTextAsync(
            path,
            """{"version":2,"feeds":[]}""" + "\n",
            TestContext.Current.CancellationToken
        );

        var code = await harness.Run("list");

        Assert.Equal(1, code);
        Assert.Contains("version 2", harness.Err, StringComparison.Ordinal);
        Assert.Contains(
            "\"version\":2",
            await File.ReadAllTextAsync(path, TestContext.Current.CancellationToken),
            StringComparison.Ordinal
        );
    }

    [Fact]
    public async Task TryAcquire_ReturnsNullWhenTheLockIsHeld()
    {
        var directory = Directory.CreateTempSubdirectory("dg-track-lock-").FullName;
        try
        {
            var path = Path.Combine(directory, "track.lock");
            using var held = await TrackLock.TryAcquireAsync(
                path,
                TimeSpan.Zero,
                TestContext.Current.CancellationToken
            );
            Assert.NotNull(held);
            Assert.Null(
                await TrackLock.TryAcquireAsync(
                    path,
                    TimeSpan.FromMilliseconds(120),
                    TestContext.Current.CancellationToken
                )
            );
        }
        finally
        {
            Directory.Delete(directory, true);
        }
    }

    private static IDisposable FailNextWrite()
    {
        TrackStore.WriteFault.Value = () => throw new IOException("disk full");
        return new Restore(() => TrackStore.WriteFault.Value = null);
    }

    private static FeedResponse RssMany(int count)
    {
        var items = new StringBuilder();
        for (var index = count; index >= 1; index--)
        {
            items.Append("<item><title>Item ")
                .Append(index)
                .Append("</title><guid>urn:")
                .Append(index)
                .Append("</guid></item>");
        }
        var xml =
            "<rss version=\"2.0\"><channel><title>Example</title>"
            + items
            + "</channel></rss>";
        return new FeedResponse(
            200,
            new Uri("https://example.com/rss"),
            null,
            null,
            Encoding.UTF8.GetBytes(xml),
            null
        );
    }

    private static FeedResponse Rss(
        string id,
        string title,
        string? extraId = null,
        string? extraTitle = null
    )
    {
        var extra = extraId is null
            ? ""
            : $"<item><title>{extraTitle}</title><link>https://example.com/two</link><guid>{extraId}</guid></item>";
        var xml = $"""
            <rss version="2.0"><channel><title>Example</title>
            <item><title>{title}</title><link>https://example.com/one</link>
            <guid>{id}</guid><pubDate>Wed, 21 Dec 2026 00:00:00 GMT</pubDate></item>
            {extra}
            </channel></rss>
            """;
        return new FeedResponse(
            200,
            new Uri("https://example.com/rss"),
            "\"v1\"",
            "Wed, 21 Dec 2026 00:00:00 GMT",
            Encoding.UTF8.GetBytes(xml),
            null
        );
    }

    private static FeedResponse Atom(
        string id,
        string title,
        string? extraId = null,
        string? extraTitle = null
    )
    {
        var extra =
            extraId is null
                ? ""
                : $"""
            <entry><title>{extraTitle}</title><id>{extraId}</id>
            <link rel="alternate" href="https://example.com/beta"/>
            <updated>2026-12-21T00:00:00Z</updated></entry>
            """;
        var xml = $"""
            <feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title>
            <entry><title>{title}</title><id>{id}</id>
            <link rel="alternate" href="https://example.com/alpha"/>
            <updated>2026-12-21T00:00:00Z</updated></entry>
            {extra}
            </feed>
            """;
        return new FeedResponse(
            200,
            new Uri("https://example.com/atom"),
            "\"atom\"",
            null,
            Encoding.UTF8.GetBytes(xml),
            null
        );
    }

    private sealed class Harness : IDisposable
    {
        private readonly MemoryStream _out = new();
        private readonly MemoryStream _err = new();

        public Harness()
        {
            Home = Directory.CreateTempSubdirectory("dg-track-").FullName;
            Http = new ScriptedFeed();
            Jobs = new RecordingScheduler();
        }

        public string Home { get; }

        public ScriptedFeed Http { get; }

        public RecordingScheduler Jobs { get; }

        public DateTimeOffset Now { get; set; } = Start;

        public string Out => Encoding.UTF8.GetString(_out.ToArray());

        public string Err => Encoding.UTF8.GetString(_err.ToArray());

        public Task<int> Run(params string[] args) =>
            Run(TestContext.Current.CancellationToken, args);

        public async Task<(int Code, string Out, string Err)> RunFresh(params string[] args)
        {
            var output = new MemoryStream();
            var error = new MemoryStream();
            var command = new TrackCommand(
                new Dictionary<string, string?> { ["DG_HOME"] = Home, ["HOME"] = Home },
                new OutputWriter(output),
                new OutputWriter(error),
                Http,
                Jobs,
                () => Now
            );
            var code = await command.RunAsync(args, TestContext.Current.CancellationToken);
            return (code, Encoding.UTF8.GetString(output.ToArray()), Encoding.UTF8.GetString(error.ToArray()));
        }

        public async Task<int> Run(CancellationToken cancellationToken, params string[] args)
        {
            _out.SetLength(0);
            _out.Position = 0;
            _err.SetLength(0);
            _err.Position = 0;
            var command = new TrackCommand(
                new Dictionary<string, string?> { ["DG_HOME"] = Home, ["HOME"] = Home },
                new OutputWriter(_out),
                new OutputWriter(_err),
                Http,
                Jobs,
                () => Now
            );
            return await command.RunAsync(args, cancellationToken);
        }

        public void Dispose() => Directory.Delete(Home, true);
    }

    private sealed class ScriptedFeed : IFeedTransport
    {
        public int Calls { get; private set; }

        public Func<Task>? Hold { get; set; }

        public Func<Uri, string?, string?, FeedResponse> Body { get; set; } =
            (_, _, _) =>
                new FeedResponse(
                    200,
                    null,
                    null,
                    null,
                    Encoding.UTF8.GetBytes("<rss version=\"2.0\"><channel></channel></rss>"),
                    null
                );

        public async Task<FeedResponse> GetAsync(
            Uri url,
            string? etag,
            string? lastModified,
            CancellationToken cancellationToken
        )
        {
            Calls++;
            var hold = Hold;
            Hold = null;
            if (hold is not null)
                await hold().ConfigureAwait(false);
            return Body(url, etag, lastModified);
        }
    }

    private sealed class RecordingScheduler : ITrackScheduler
    {
        public List<TrackJobSpec> Added { get; } = [];

        public List<string> Removed { get; } = [];

        public Dictionary<string, TrackJobSpec> Stored { get; } = new(StringComparer.Ordinal);

        public TrackJobOutcome AddResult { get; set; } = TrackJobOutcome.Done();

        public TrackJobOutcome RemoveResult { get; set; } = TrackJobOutcome.Done();

        public int FailAdds { get; set; }

        public CancellationTokenSource? CancelAfterRemove { get; set; }

        public Task<TrackJobOutcome> AddAsync(
            TrackJobSpec spec,
            CancellationToken cancellationToken
        )
        {
            cancellationToken.ThrowIfCancellationRequested();
            Added.Add(spec);
            if (FailAdds > 0)
            {
                FailAdds--;
                return Task.FromResult(TrackJobOutcome.Failed("disk full"));
            }
            if (!AddResult.Ok)
                return Task.FromResult(AddResult);
            Stored[spec.Name] = spec;
            return Task.FromResult(AddResult);
        }

        public Task<TrackJobOutcome> RemoveAsync(string name, CancellationToken cancellationToken)
        {
            Removed.Add(name);
            if (!RemoveResult.Ok)
                return Task.FromResult(RemoveResult);
            Stored.Remove(name);
            CancelAfterRemove?.Cancel();
            return Task.FromResult(RemoveResult);
        }

        public Task<bool?> ReadEnabledAsync(string name, CancellationToken cancellationToken) =>
            Task.FromResult(Stored.TryGetValue(name, out var spec) ? spec.Enabled : (bool?)null);
    }

    private sealed class Restore(Action restore) : IDisposable
    {
        public void Dispose() => restore();
    }
}

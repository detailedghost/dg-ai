using System.Collections.Immutable;

namespace Dg.Daemon.Track;

public sealed record TrackCheckOptions(string? FeedId, bool Force);

public sealed record TrackNewItem(
    string FeedId,
    string FeedName,
    string Fingerprint,
    string Title,
    string? Url,
    string? Meta
);

public sealed record TrackFailure(string FeedId, string Error, int Failures)
{
    public bool Unreachable => Failures >= TrackLimits.UnreachableAfter;
}

public sealed record TrackBaseline(string FeedId, int Count);

public sealed record TrackReport(
    int Checked,
    int Due,
    ImmutableArray<TrackBaseline> Baselined,
    ImmutableArray<TrackNewItem> NewItems,
    ImmutableArray<string> Unchanged,
    ImmutableArray<TrackFailure> Failed,
    ImmutableArray<string> SkippedNotDue
);

public sealed class TrackEngine(
    IFeedTransport transport,
    Func<DateTimeOffset> clock,
    int seenCap = TrackLimits.SeenCap
)
{
    public async Task<(TrackFile File, TrackReport Report)> CheckAsync(
        TrackFile file,
        TrackCheckOptions options,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(file);
        ArgumentNullException.ThrowIfNull(options);
        var now = clock();
        var baselined = ImmutableArray.CreateBuilder<TrackBaseline>();
        var fresh = ImmutableArray.CreateBuilder<TrackNewItem>();
        var unchanged = ImmutableArray.CreateBuilder<string>();
        var failed = ImmutableArray.CreateBuilder<TrackFailure>();
        var skipped = ImmutableArray.CreateBuilder<string>();
        var checkedCount = 0;
        var dueCount = 0;
        if (options.FeedId is not null && file.Find(options.FeedId) is null)
            throw new TrackStateException($"no feed {options.FeedId}");
        foreach (var feed in file.Feeds)
        {
            if (options.FeedId is not null && feed.Id != options.FeedId)
                continue;
            var due =
                feed.FetchedAt is null || now >= feed.FetchedAt.Value.AddSeconds(feed.EverySeconds);
            if (options.FeedId is null && !options.Force && !due)
            {
                skipped.Add(feed.Id);
                continue;
            }
            checkedCount++;
            dueCount++;
            var (next, outcome) = await OneAsync(feed, now, cancellationToken)
                .ConfigureAwait(false);
            file = file.Replace(next);
            switch (outcome)
            {
                case BaselineOutcome baseline:
                    baselined.Add(new TrackBaseline(feed.Id, baseline.Count));
                    break;
                case NewOutcome created when created.Items.Length == 0:
                    unchanged.Add(feed.Id);
                    break;
                case NewOutcome created:
                    fresh.AddRange(created.Items);
                    break;
                case FailedOutcome error:
                    failed.Add(new TrackFailure(feed.Id, error.Error, next.Failures));
                    break;
            }
        }
        return (
            file with
            {
                LastCheckAt = now,
            },
            new TrackReport(
                checkedCount,
                dueCount,
                baselined.ToImmutable(),
                fresh.ToImmutable(),
                unchanged.ToImmutable(),
                failed.ToImmutable(),
                skipped.ToImmutable()
            )
        );
    }

    private async Task<(TrackFeed Feed, CheckOutcome Outcome)> OneAsync(
        TrackFeed feed,
        DateTimeOffset now,
        CancellationToken cancellationToken
    )
    {
        if (!Uri.TryCreate(feed.Url, UriKind.Absolute, out var url))
            return Failed(feed, now, "the stored url is not absolute");
        FeedResponse response;
        try
        {
            response = await transport
                .GetAsync(url, feed.Etag, feed.LastModified, cancellationToken)
                .ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is IOException or HttpRequestException)
        {
            return Failed(feed, now, ex.Message);
        }
        if (response.Error is not null)
            return Failed(feed, now, response.Error);
        var finalUrl = response.FinalUrl ?? url;
        if (response.IsNotModified)
        {
            return (
                feed with
                {
                    Etag = response.Etag ?? feed.Etag,
                    LastModified = response.LastModified ?? feed.LastModified,
                    FetchedAt = now,
                    Failures = 0,
                },
                new NewOutcome([])
            );
        }
        if (!response.IsOk || response.Body is null)
            return Failed(feed, now, response.Error ?? $"HTTP {response.Status}");
        var parsed = SyndicationParse.Parse(response.Body);
        if (!parsed.IsOk || parsed.Document is null)
            return Failed(feed, now, parsed.Error ?? "the feed did not parse");
        var known = new HashSet<string>(feed.Seen, StringComparer.Ordinal);
        var current = new List<string>();
        var currentIds = new HashSet<string>(StringComparer.Ordinal);
        var items = ImmutableArray.CreateBuilder<TrackNewItem>();
        foreach (var entry in parsed.Document.Entries)
        {
            var fingerprint = FeedIdentity.Of(entry, finalUrl);
            if (currentIds.Add(fingerprint))
                current.Add(fingerprint);
            if (!known.Add(fingerprint))
                continue;
            if (feed.Baselined)
            {
                var title = SyndicationParse.Truncate(
                    entry.Title ?? "(untitled)",
                    TrackLimits.TitleCap
                );
                if (title.Length == 0)
                    title = "(untitled)";
                var meta =
                    entry.Published
                    ?? (
                        entry.Summary is null
                            ? null
                            : SyndicationParse.Truncate(entry.Summary, TrackLimits.MetaCap)
                    );
                items.Add(
                    new TrackNewItem(
                        feed.Id,
                        feed.Name,
                        fingerprint,
                        title,
                        FeedIdentity.Absolute(entry.Link, finalUrl),
                        string.IsNullOrEmpty(meta) ? null : meta
                    )
                );
            }
        }
        var seen = KeepSeen(current, feed.Seen, seenCap);
        var name = feed.Name;
        if (
            !feed.Baselined
            && parsed.Document.Title is { Length: > 0 } titleText
            && url.IdnHost == feed.Name
        )
            name = SyndicationParse.Truncate(titleText, TrackLimits.NameCap);
        var updated = feed with
        {
            Name = name,
            Etag = response.Etag,
            LastModified = response.LastModified,
            FetchedAt = now,
            Failures = 0,
            Baselined = true,
            Seen = [.. seen],
        };
        return feed.Baselined
            ? (updated, new NewOutcome(items.ToImmutable()))
            : (updated, new BaselineOutcome(parsed.Document.Entries.Length));
    }

    private static List<string> KeepSeen(
        List<string> current,
        ImmutableArray<string> previous,
        int seenCap
    )
    {
        var kept = new List<string>(Math.Min(seenCap, current.Count + previous.Length));
        var keptIds = new HashSet<string>(StringComparer.Ordinal);
        foreach (var id in current)
        {
            if (kept.Count == seenCap)
                break;
            if (keptIds.Add(id))
                kept.Add(id);
        }
        for (var index = previous.Length - 1; index >= 0 && kept.Count < seenCap; index--)
        {
            var id = previous[index];
            if (keptIds.Add(id))
                kept.Add(id);
        }
        return kept;
    }

    private static (TrackFeed Feed, CheckOutcome Outcome) Failed(
        TrackFeed feed,
        DateTimeOffset now,
        string error
    ) => (feed with { FetchedAt = now, Failures = feed.Failures + 1 }, new FailedOutcome(error));

    private abstract record CheckOutcome;

    private sealed record BaselineOutcome(int Count) : CheckOutcome;

    private sealed record NewOutcome(ImmutableArray<TrackNewItem> Items) : CheckOutcome;

    private sealed record FailedOutcome(string Error) : CheckOutcome;
}

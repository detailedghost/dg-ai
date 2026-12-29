using System.Globalization;
using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Output;

namespace Dg.Daemon.Track;

internal sealed class TrackOutput(OutputWriter output, OutputWriter error)
{
    public const string HelpText = """
        Usage: dg track add <https-url> [--name NAME] [--to IDENTITY] [--every 5m]
               [--state DIR] [--json]
               dg track list [--state DIR] [--json]
               dg track remove <id> [--to [IDENTITY]] [--state DIR] [--json]
               dg track check [<id>] [--dry-run] [--force] [--items]
               [--state DIR] [--json]

        add       remember an RSS 2.0 or Atom feed. The same url keeps its id and seen set.
        list      print tracked feeds.
        remove    delete a feed. --to clears only its subscriber.
        check     fetch feeds that are due, remember new entries, and print them.
        --to      daemon identity that dg job notifies, such as sentinel.
        --every   at least 300s. The default is 5m.
        --items   print one JSON object per new entry for a feed job.
        --force   fetch every feed now. check <id> already does that for one feed.
        --dry-run fetch and print the diff. Write nothing.
        --state   directory that holds track.json. A job passes this so it finds the file.

        The first fetch records the current entries and sends nothing.
        With --to, add writes a disabled job track-<id> (feed: true, notify IDENTITY).
        Run dg job enable track-<id> so the daemon calls check --items --state and notifies.
        """;

    public void Help() => output.WriteLine(HelpText);

    public int Fail(string message)
    {
        error.WriteLine($"dg track: {message}");
        return 1;
    }

    public void WriteAdd(
        string directory,
        TrackFeed feed,
        bool created,
        TrackJobOutcome? job,
        bool json
    )
    {
        if (json)
        {
            var properties = new List<KeyValuePair<string, JsValue>>
            {
                new("id", JsRecords.String(feed.Id)),
                new("name", JsRecords.String(feed.Name)),
                new("url", JsRecords.String(feed.Url)),
                new("every_s", JsRecords.Number(feed.EverySeconds)),
                new("added", JsRecords.Bool(created)),
            };
            if (feed.To is not null)
                properties.Add(new("to", JsRecords.String(feed.To)));
            if (feed.Job is not null)
                properties.Add(new("job", JsRecords.String(feed.Job)));
            if (job is not null)
                properties.Add(new("job_added", JsRecords.Bool(job.Ok)));
            if (job is { Ok: false, Detail: { } detail })
                properties.Add(new("job_error", JsRecords.String(detail)));
            Line(properties);
        }
        else
        {
            output.WriteLine($"{(created ? "added" : "updated")} {feed.Id} {feed.Name} {feed.Url}");
        }
        if (job is { Ok: true } && feed.To is not null && feed.Job is not null)
            error.WriteLine($"next: dg job enable {feed.Job}");
        else if (job is { Ok: false, Detail: { } jobError })
        {
            error.WriteLine($"dg track: job was not added: {jobError}");
            if (feed.To is not null)
                error.WriteLine(ManualJob(directory, feed));
        }
    }

    public void WriteList(TrackFile file, bool json)
    {
        if (json)
        {
            var feeds = new List<JsValue>(file.Feeds.Length);
            foreach (var feed in file.Feeds)
            {
                var properties = new List<KeyValuePair<string, JsValue>>
                {
                    new("id", JsRecords.String(feed.Id)),
                    new("name", JsRecords.String(feed.Name)),
                    new("url", JsRecords.String(feed.Url)),
                    new("every_s", JsRecords.Number(feed.EverySeconds)),
                    new("seen", JsRecords.Number(feed.Seen.Length)),
                    new("failures", JsRecords.Number(feed.Failures)),
                    new("baselined", JsRecords.Bool(feed.Baselined)),
                    new(
                        "unreachable",
                        JsRecords.Bool(feed.Failures >= TrackLimits.UnreachableAfter)
                    ),
                };
                if (feed.To is not null)
                    properties.Add(new("to", JsRecords.String(feed.To)));
                if (feed.Job is not null)
                    properties.Add(new("job", JsRecords.String(feed.Job)));
                if (feed.FetchedAt is { } fetched)
                    properties.Add(new("fetched_at", JsRecords.String(TrackJson.Stamp(fetched))));
                feeds.Add(JsRecords.Object(properties));
            }
            Line([new("feeds", JsRecords.Array(feeds))]);
            return;
        }
        if (file.Feeds.Length == 0)
        {
            output.WriteLine("no feeds");
            return;
        }
        foreach (var feed in file.Feeds)
        {
            var to = feed.To is null ? "" : $"  to {feed.To}";
            var health =
                feed.Failures >= TrackLimits.UnreachableAfter
                    ? $"  failures {feed.Failures} unreachable"
                    : $"  failures {feed.Failures}";
            var every = TrackJson.EveryText(feed.EverySeconds);
            output.WriteLine(
                $"{feed.Id}  {feed.Name}  {feed.Url}  {every}{to}  seen {feed.Seen.Length}{health}"
            );
        }
    }

    public void WriteRemove(TrackFeed feed, bool removed, bool json)
    {
        if (json)
        {
            Line([new("id", JsRecords.String(feed.Id)), new("removed", JsRecords.Bool(removed))]);
            return;
        }
        output.WriteLine(removed ? $"removed {feed.Id}" : $"cleared subscriber on {feed.Id}");
    }

    public void WriteCheck(TrackReport report, bool json, bool dryRun)
    {
        if (json)
        {
            var properties = new List<KeyValuePair<string, JsValue>>
            {
                new("checked", JsRecords.Number(report.Checked)),
                new("due", JsRecords.Number(report.Due)),
                new(
                    "baselined",
                    Rows(
                        report.Baselined,
                        row =>
                            [
                                new("id", JsRecords.String(row.FeedId)),
                                new("count", JsRecords.Number(row.Count)),
                            ]
                    )
                ),
                new("new", Rows(report.NewItems, ItemRow)),
                new("unchanged", JsRecords.Strings(report.Unchanged)),
                new("failed", Rows(report.Failed, FailureRow)),
                new("skipped_not_due", JsRecords.Strings(report.SkippedNotDue)),
                new("dry_run", JsRecords.Bool(dryRun)),
            };
            Line(properties);
            return;
        }
        if (report.Checked == 0 && report.SkippedNotDue.Length == 0)
        {
            output.WriteLine("no feeds");
            return;
        }
        foreach (var row in report.Baselined)
            output.WriteLine(
                $"{row.FeedId}  baseline {row.Count.ToString(CultureInfo.InvariantCulture)}"
            );
        var groups = new Dictionary<string, List<TrackNewItem>>(StringComparer.Ordinal);
        foreach (var item in report.NewItems)
        {
            if (!groups.TryGetValue(item.FeedId, out var list))
            {
                list = [];
                groups.Add(item.FeedId, list);
            }
            list.Add(item);
        }
        foreach (var (id, items) in groups)
        {
            output.WriteLine($"{id}  {items.Count.ToString(CultureInfo.InvariantCulture)} new");
            foreach (var item in items)
                output.WriteLine($"- {item.Title}");
        }
        foreach (var id in report.Unchanged)
            output.WriteLine($"{id}  no change");
        foreach (var failure in report.Failed)
        {
            var mark = failure.Unreachable
                ? $"{failure.Failures.ToString(CultureInfo.InvariantCulture)}, unreachable"
                : failure.Failures.ToString(CultureInfo.InvariantCulture);
            output.WriteLine($"{failure.FeedId}  failed ({mark}): {failure.Error}");
        }
        foreach (var id in report.SkippedNotDue)
            output.WriteLine($"{id}  not due");
    }

    public void WriteItems(TrackReport report, bool prefixName)
    {
        foreach (var item in report.NewItems)
        {
            var title = prefixName
                ? SyndicationParse.Truncate($"{item.FeedName}: {item.Title}", TrackLimits.TitleCap)
                : item.Title;
            var properties = new List<KeyValuePair<string, JsValue>>
            {
                new("id", JsRecords.String(item.Fingerprint)),
                new("title", JsRecords.String(title)),
            };
            if (item.Url is not null)
                properties.Add(new("url", JsRecords.String(item.Url)));
            if (item.Meta is not null)
                properties.Add(new("meta", JsRecords.String(item.Meta)));
            Line(properties);
        }
        foreach (var failure in report.Failed)
            error.WriteLine($"dg track: {failure.FeedId}: {failure.Error}");
    }

    public void JobError(string message) => error.WriteLine($"dg track: {message}");

    private static List<KeyValuePair<string, JsValue>> ItemRow(TrackNewItem item)
    {
        var row = new List<KeyValuePair<string, JsValue>>
        {
            new("feed", JsRecords.String(item.FeedId)),
            new("id", JsRecords.String(item.Fingerprint)),
            new("title", JsRecords.String(item.Title)),
        };
        if (item.Url is not null)
            row.Add(new("url", JsRecords.String(item.Url)));
        if (item.Meta is not null)
            row.Add(new("meta", JsRecords.String(item.Meta)));
        return row;
    }

    private static List<KeyValuePair<string, JsValue>> FailureRow(TrackFailure failure) =>
        [
            new("id", JsRecords.String(failure.FeedId)),
            new("error", JsRecords.String(failure.Error)),
            new("failures", JsRecords.Number(failure.Failures)),
            new("unreachable", JsRecords.Bool(failure.Unreachable)),
        ];

    private static JsValue Rows<T>(
        IReadOnlyList<T> rows,
        Func<T, List<KeyValuePair<string, JsValue>>> shape
    )
    {
        var items = new List<JsValue>(rows.Count);
        foreach (var row in rows)
            items.Add(JsRecords.Object(shape(row)));
        return JsRecords.Array(items);
    }

    private void Line(List<KeyValuePair<string, JsValue>> properties) =>
        output.WriteLine(Encoding.UTF8.GetString(JsJson.Stringify(JsRecords.Object(properties))));

    private static string ManualJob(string directory, TrackFeed feed) =>
        "dg job add --name "
        + Quote(feed.Job ?? "track-" + feed.Id)
        + " --every "
        + TrackJson.EveryText(feed.EverySeconds)
        + " --feed --notify "
        + Quote(feed.To ?? "")
        + " --cwd "
        + Quote(directory)
        + " -- "
        + Quote(Environment.ProcessPath ?? "dg")
        + " track check "
        + Quote(feed.Id)
        + " --items --state "
        + Quote(directory);

    private static string Quote(string value) =>
        value.Any(character => char.IsWhiteSpace(character) || character == '"')
            ? "\"" + value.Replace("\"", "\\\"", StringComparison.Ordinal) + "\""
            : value;
}

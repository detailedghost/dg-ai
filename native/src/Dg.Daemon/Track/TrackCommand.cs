using System.Collections.Immutable;
using System.Globalization;
using System.Text;
using Dg.Core.Abstractions;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Output;
using Dg.Core.Paths;

namespace Dg.Daemon.Track;

public sealed class TrackCommand : ICommand
{
    private readonly IReadOnlyDictionary<string, string?> _env;
    private readonly OutputWriter _output;
    private readonly OutputWriter _error;
    private readonly IFeedTransport? _transport;
    private readonly ITrackScheduler? _scheduler;
    private readonly Func<DateTimeOffset> _clock;

    public TrackCommand(
        IReadOnlyDictionary<string, string?> env,
        OutputWriter output,
        OutputWriter error
    )
        : this(env, output, error, null, null, null) { }

    public TrackCommand(
        IReadOnlyDictionary<string, string?> env,
        OutputWriter output,
        OutputWriter error,
        IFeedTransport? transport,
        ITrackScheduler? scheduler,
        Func<DateTimeOffset>? clock
    )
    {
        ArgumentNullException.ThrowIfNull(env);
        ArgumentNullException.ThrowIfNull(output);
        ArgumentNullException.ThrowIfNull(error);
        _env = env;
        _output = output;
        _error = error;
        _transport = transport;
        _scheduler = scheduler;
        _clock = clock ?? (() => DateTimeOffset.UtcNow);
    }

    public string Name => "track";

    public async ValueTask<int> RunAsync(
        ReadOnlyMemory<string> args,
        CancellationToken cancellationToken
    )
    {
        var owned = _transport is null;
        var transport = _transport ?? new FeedHttpClient();
        try
        {
            var code = await ExecuteAsync(args.ToArray(), transport, cancellationToken)
                .ConfigureAwait(false);
            _output.Flush();
            _error.Flush();
            return code;
        }
        finally
        {
            if (owned && transport is IDisposable disposable)
                disposable.Dispose();
        }
    }

    private async Task<int> ExecuteAsync(
        string[] args,
        IFeedTransport transport,
        CancellationToken cancellationToken
    )
    {
        var parsed = Parse(args);
        if (parsed.Error is not null)
            return Fail(parsed.Error);
        if (parsed.Help || parsed.Verb is null)
        {
            _output.WriteLine(HelpText);
            return 0;
        }
        if (!TryDirectory(parsed.State, out var directory))
            return 1;
        var store = new TrackStore(directory);
        var scheduler = _scheduler ?? new DaemonTrackScheduler(_env, _output, _error);
        try
        {
            return parsed.Verb switch
            {
                "add" => await AddAsync(store, scheduler, parsed, cancellationToken)
                    .ConfigureAwait(false),
                "list" => await ListAsync(store, parsed, cancellationToken).ConfigureAwait(false),
                "remove" => await RemoveAsync(store, scheduler, parsed, cancellationToken)
                    .ConfigureAwait(false),
                "check" => await CheckAsync(store, transport, parsed, cancellationToken)
                    .ConfigureAwait(false),
                _ => Fail($"unknown command \"{parsed.Verb}\""),
            };
        }
        catch (TrackStateException ex)
        {
            return Fail(ex.Message);
        }
    }

    private async Task<int> AddAsync(
        TrackStore store,
        ITrackScheduler scheduler,
        Parsed parsed,
        CancellationToken cancellationToken
    )
    {
        if (parsed.Positionals.Count != 1)
            return Fail(
                "usage: dg track add <https-url> [--name NAME] [--to IDENTITY] [--every 5m]"
            );
        if (!FeedUrls.TryCanonical(parsed.Positionals[0], out var uri, out var urlError))
            return Fail(urlError!);
        if (parsed.ToSet && string.IsNullOrEmpty(parsed.To))
            return Fail("--to needs an identity");
        if (parsed.To is not null && !IsIdentity(parsed.To))
            return Fail("--to must be one daemon identity, such as sentinel");
        if (parsed.Name is not null && !IsName(parsed.Name))
            return Fail("--name must be 1 to 80 characters");
        int? every = null;
        if (parsed.Every is not null)
        {
            if (!TryEvery(parsed.Every, out var seconds, out var everyError))
                return Fail(everyError!);
            every = seconds;
        }
        var code = await store
            .WithAsync(
                TrackLimits.LockWait,
                async (file, ct) =>
                {
                    var existing = file.FindUrl(uri.AbsoluteUri);
                    var created = existing is null;
                    var feed =
                        existing
                        ?? new TrackFeed
                        {
                            Id = file.NextId(),
                            Name = parsed.Name ?? uri.IdnHost,
                            Url = uri.AbsoluteUri,
                            EverySeconds = every ?? TrackLimits.MinIntervalSeconds,
                        };
                    if (!created)
                    {
                        feed = feed with
                        {
                            Name = parsed.Name ?? feed.Name,
                            EverySeconds = every ?? feed.EverySeconds,
                            To = parsed.ToSet ? parsed.To : feed.To,
                        };
                    }
                    else if (parsed.ToSet)
                    {
                        feed = feed with { To = parsed.To };
                    }
                    TrackJobOutcome? job = null;
                    var retimed = !created && every is not null && feed.Job is not null;
                    if (parsed.ToSet || retimed)
                        (feed, job) = await ScheduleAsync(scheduler, store, feed, ct)
                            .ConfigureAwait(false);
                    var next = created
                        ? file with
                        {
                            Feeds = file.Feeds.Add(feed),
                        }
                        : file.Replace(feed);
                    WriteAdd(store.Directory, feed, created, job, parsed.Json);
                    return (next, 0);
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        return Locked(code);
    }

    private async Task<int> ListAsync(
        TrackStore store,
        Parsed parsed,
        CancellationToken cancellationToken
    )
    {
        if (parsed.Positionals.Count != 0)
            return Fail("usage: dg track list [--json]");
        var code = await store
            .WithAsync(
                TrackLimits.LockWait,
                (file, _) =>
                {
                    WriteList(file, parsed.Json);
                    return Task.FromResult<(TrackFile?, int)>((null, 0));
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        return Locked(code);
    }

    private async Task<int> RemoveAsync(
        TrackStore store,
        ITrackScheduler scheduler,
        Parsed parsed,
        CancellationToken cancellationToken
    )
    {
        if (parsed.Positionals.Count != 1)
            return Fail("usage: dg track remove <id> [--to]");
        var id = parsed.Positionals[0];
        var code = await store
            .WithAsync(
                TrackLimits.LockWait,
                async (file, ct) =>
                {
                    var feed = file.Find(id);
                    if (feed is null)
                        throw new TrackStateException($"no feed {id}");
                    if (parsed.ToSet)
                    {
                        if (
                            parsed.To is not null
                            && !string.Equals(feed.To, parsed.To, StringComparison.Ordinal)
                        )
                            throw new TrackStateException(
                                $"feed {id} has no subscriber {parsed.To}"
                            );
                        if (feed.Job is not null)
                            await scheduler.RemoveAsync(feed.Job, ct).ConfigureAwait(false);
                        var cleared = feed with { To = null, Job = null };
                        WriteRemove(cleared, removed: false, parsed.Json);
                        return (file.Replace(cleared), 0);
                    }
                    if (feed.Job is not null)
                        await scheduler.RemoveAsync(feed.Job, ct).ConfigureAwait(false);
                    WriteRemove(feed, removed: true, parsed.Json);
                    return (file.Without(id), 0);
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        return Locked(code);
    }

    private async Task<int> CheckAsync(
        TrackStore store,
        IFeedTransport transport,
        Parsed parsed,
        CancellationToken cancellationToken
    )
    {
        if (parsed.Positionals.Count > 1)
            return Fail("usage: dg track check [<id>] [--dry-run] [--force] [--items] [--json]");
        if (parsed.Items && parsed.Json)
            return Fail("use one of --items and --json");
        var id = parsed.Positionals.Count == 0 ? null : parsed.Positionals[0];
        var engine = new TrackEngine(transport, _clock);
        var existed = File.Exists(store.FilePath);
        var code = await store
            .WithAsync(
                TimeSpan.Zero,
                async (file, ct) =>
                {
                    var (next, report) = await engine
                        .CheckAsync(file, new TrackCheckOptions(id, parsed.Force), ct)
                        .ConfigureAwait(false);
                    if (parsed.Items)
                        WriteItems(report, id is null);
                    else
                        WriteCheck(report, parsed.Json, parsed.DryRun);
                    var write = !parsed.DryRun && (existed || next.Feeds.Length > 0);
                    return (write ? next : null, 0);
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        return Locked(code);
    }

    private int Locked(int code)
    {
        if (code != 2)
            return code;
        Fail("the lock is held");
        return 2;
    }

    private async Task<(TrackFeed Feed, TrackJobOutcome Outcome)> ScheduleAsync(
        ITrackScheduler scheduler,
        TrackStore store,
        TrackFeed feed,
        CancellationToken cancellationToken
    )
    {
        var name = feed.Job ?? "track-" + feed.Id;
        if (!JobNames.IsJobName(name))
            return (
                feed with
                {
                    Job = null,
                    To = feed.To,
                },
                TrackJobOutcome.Failed($"\"{name}\" is not a job name")
            );
        if (feed.To is null)
        {
            if (feed.Job is not null)
                await scheduler.RemoveAsync(feed.Job, cancellationToken).ConfigureAwait(false);
            return (feed with { Job = null }, TrackJobOutcome.Done());
        }
        if (feed.Job is not null)
            await scheduler.RemoveAsync(feed.Job, cancellationToken).ConfigureAwait(false);
        var spec = new TrackJobSpec(
            name,
            TrackJson.EveryText(feed.EverySeconds),
            feed.To,
            store.Directory,
            [
                Environment.ProcessPath ?? "dg",
                "track",
                "check",
                feed.Id,
                "--items",
                "--state",
                store.Directory,
            ]
        );
        var outcome = await scheduler.AddAsync(spec, cancellationToken).ConfigureAwait(false);
        return (feed with { Job = name }, outcome);
    }

    private void WriteAdd(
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
            Line(_output, properties);
        }
        else
        {
            _output.WriteLine(
                $"{(created ? "added" : "updated")} {feed.Id} {feed.Name} {feed.Url}"
            );
        }
        if (job is { Ok: true } && feed.To is not null && feed.Job is not null)
            _error.WriteLine($"next: dg job enable {feed.Job}");
        else if (job is { Ok: false, Detail: { } error })
        {
            _error.WriteLine($"dg track: job was not added: {error}");
            if (feed.Job is not null && feed.To is not null)
                _error.WriteLine(ManualJob(directory, feed));
        }
    }

    private void WriteList(TrackFile file, bool json)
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
                    new("unreachable", JsRecords.Bool(feed.Failures >= 3)),
                };
                if (feed.To is not null)
                    properties.Add(new("to", JsRecords.String(feed.To)));
                if (feed.Job is not null)
                    properties.Add(new("job", JsRecords.String(feed.Job)));
                if (feed.FetchedAt is { } fetched)
                    properties.Add(new("fetched_at", JsRecords.String(TrackJson.Stamp(fetched))));
                feeds.Add(JsRecords.Object(properties));
            }
            Line(_output, [new("feeds", JsRecords.Array(feeds))]);
            return;
        }
        if (file.Feeds.Length == 0)
        {
            _output.WriteLine("no feeds");
            return;
        }
        foreach (var feed in file.Feeds)
        {
            var to = feed.To is null ? "" : $"  to {feed.To}";
            var health =
                feed.Failures >= 3
                    ? $"  failures {feed.Failures} unreachable"
                    : $"  failures {feed.Failures}";
            _output.WriteLine(
                $"{feed.Id}  {feed.Name}  {feed.Url}  {TrackJson.EveryText(feed.EverySeconds)}{to}  seen {feed.Seen.Length}{health}"
            );
        }
    }

    private void WriteRemove(TrackFeed feed, bool removed, bool json)
    {
        if (json)
        {
            Line(
                _output,
                [new("id", JsRecords.String(feed.Id)), new("removed", JsRecords.Bool(removed))]
            );
            return;
        }
        _output.WriteLine(removed ? $"removed {feed.Id}" : $"cleared subscriber on {feed.Id}");
    }

    private void WriteCheck(TrackReport report, bool json, bool dryRun)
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
            Line(_output, properties);
            return;
        }
        if (report.Checked == 0 && report.SkippedNotDue.Length == 0)
        {
            _output.WriteLine("no feeds");
            return;
        }
        foreach (var row in report.Baselined)
            _output.WriteLine(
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
            _output.WriteLine($"{id}  {items.Count.ToString(CultureInfo.InvariantCulture)} new");
            foreach (var item in items)
                _output.WriteLine($"- {item.Title}");
        }
        foreach (var id in report.Unchanged)
            _output.WriteLine($"{id}  no change");
        foreach (var failure in report.Failed)
        {
            var mark = failure.Unreachable
                ? $"{failure.Failures.ToString(CultureInfo.InvariantCulture)}, unreachable"
                : failure.Failures.ToString(CultureInfo.InvariantCulture);
            _output.WriteLine($"{failure.FeedId}  failed ({mark}): {failure.Error}");
        }
        foreach (var id in report.SkippedNotDue)
            _output.WriteLine($"{id}  not due");
    }

    private void WriteItems(TrackReport report, bool prefixName)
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
            Line(_output, properties);
        }
        foreach (var failure in report.Failed)
            _error.WriteLine($"dg track: {failure.FeedId}: {failure.Error}");
    }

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

    private static void Line(OutputWriter output, List<KeyValuePair<string, JsValue>> properties) =>
        output.WriteLine(Encoding.UTF8.GetString(JsJson.Stringify(JsRecords.Object(properties))));

    private static string ManualJob(string directory, TrackFeed feed) =>
        "dg job add --name "
        + Quote(feed.Job ?? "")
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

    private bool TryDirectory(string? state, out string directory)
    {
        if (state is not null)
        {
            directory = Path.GetFullPath(state);
            return true;
        }
        var paths = DgPaths.Resolve(DgPathSeams.Current(_env));
        if (!paths.IsOk)
        {
            Fail(paths.Error!.Message);
            directory = "";
            return false;
        }
        directory = paths.Value!.StateDir;
        return true;
    }

    private static bool TryEvery(string text, out int seconds, out string? error)
    {
        if (!JobIntervals.TryParseEvery(text, "--every", out var milliseconds, out error))
        {
            seconds = 0;
            return false;
        }
        if (milliseconds < TrackLimits.MinIntervalSeconds * 1000 || milliseconds % 1000 != 0)
        {
            seconds = 0;
            error =
                $"--every must be at least {TrackLimits.MinIntervalSeconds.ToString(CultureInfo.InvariantCulture)}s";
            return false;
        }
        seconds = (int)(milliseconds / 1000);
        error = null;
        return true;
    }

    private static bool IsIdentity(string value)
    {
        if (value.Length is < 1 or > 128 || value[0] == '-')
            return false;
        foreach (var character in value)
        {
            if (char.IsWhiteSpace(character) || character is '"' or '\\')
                return false;
        }
        return true;
    }

    private static bool IsName(string value) =>
        value.Length is >= 1 and <= TrackLimits.NameCap
        && !value.Contains('\n')
        && !value.Contains('\r');

    private static string Quote(string value) =>
        value.Any(character => char.IsWhiteSpace(character) || character == '"')
            ? "\"" + value.Replace("\"", "\\\"", StringComparison.Ordinal) + "\""
            : value;

    private int Fail(string message)
    {
        _error.WriteLine($"dg track: {message}");
        return 1;
    }

    private static Parsed Parse(string[] args)
    {
        var parsed = new Parsed();
        for (var index = 0; index < args.Length; index++)
        {
            var token = args[index];
            if (token is "--help" or "-h")
            {
                parsed.Help = true;
                continue;
            }
            if (token == "--")
            {
                for (var rest = index + 1; rest < args.Length; rest++)
                    parsed.Positionals.Add(args[rest]);
                break;
            }
            if (!token.StartsWith('-'))
            {
                parsed.Positionals.Add(token);
                continue;
            }
            var equals = token.IndexOf('=', StringComparison.Ordinal);
            var name = equals < 0 ? token : token[..equals];
            var inline = equals < 0 ? null : token[(equals + 1)..];
            switch (name)
            {
                case "--json":
                case "--dry-run":
                case "--force":
                case "--items":
                    if (inline is not null)
                        return parsed.Bad($"{name} takes no value");
                    SetFlag(parsed, name);
                    break;
                case "--state":
                case "--name":
                case "--every":
                    if (!Take(args, ref index, inline, out var value))
                        return parsed.Bad($"{name} needs a value");
                    if (!SetValue(parsed, name, value))
                        return parsed.Bad($"{name} was given twice");
                    break;
                case "--to":
                    if (parsed.ToSet)
                        return parsed.Bad("--to was given twice");
                    parsed.ToSet = true;
                    if (inline is not null)
                        parsed.To = inline;
                    else if (index + 1 < args.Length && !args[index + 1].StartsWith('-'))
                        parsed.To = args[++index];
                    break;
                default:
                    return parsed.Bad($"unknown option {name}");
            }
        }
        if (parsed.Positionals.Count > 0)
        {
            parsed.Verb = parsed.Positionals[0];
            parsed.Positionals.RemoveAt(0);
        }
        return parsed;
    }

    private static bool Take(string[] args, ref int index, string? inline, out string value)
    {
        if (inline is not null)
        {
            value = inline;
            return true;
        }
        if (index + 1 >= args.Length || args[index + 1].StartsWith('-'))
        {
            value = "";
            return false;
        }
        value = args[++index];
        return true;
    }

    private static void SetFlag(Parsed parsed, string name)
    {
        switch (name)
        {
            case "--json":
                parsed.Json = true;
                break;
            case "--dry-run":
                parsed.DryRun = true;
                break;
            case "--force":
                parsed.Force = true;
                break;
            case "--items":
                parsed.Items = true;
                break;
        }
    }

    private static bool SetValue(Parsed parsed, string name, string value)
    {
        switch (name)
        {
            case "--state" when parsed.State is null:
                parsed.State = value;
                return true;
            case "--name" when parsed.Name is null:
                parsed.Name = value;
                return true;
            case "--every" when parsed.Every is null:
                parsed.Every = value;
                return true;
            default:
                return false;
        }
    }

    private const string HelpText = """
        Usage: dg track add <https-url> [--name NAME] [--to IDENTITY] [--every 5m] [--json]
               dg track list [--json]
               dg track remove <id> [--to [IDENTITY]] [--json]
               dg track check [<id>] [--dry-run] [--force] [--items] [--json]

        add       remember an RSS 2.0 or Atom feed. The same url keeps its id and seen set.
        list      print tracked feeds.
        remove    delete a feed. --to clears only its subscriber.
        check     fetch feeds that are due, remember new entries, and print them.
        --to      daemon identity that dg job notifies, such as sentinel.
        --every   at least 300s. The default is 5m.
        --items   print one JSON object per new entry for a feed job.
        --force   fetch every feed now. check <id> already does that for one feed.
        --state   directory that holds track.json. A job passes this so it finds the file.

        The first fetch records the current entries and sends nothing.
        With --to, add writes a disabled job track-<id> (feed: true, notify IDENTITY).
        Run dg job enable track-<id> so the daemon calls check --items and notifies that identity.
        """;

    private sealed class Parsed
    {
        public string? Verb { get; set; }

        public List<string> Positionals { get; } = [];

        public string? State { get; set; }

        public string? Name { get; set; }

        public string? To { get; set; }

        public bool ToSet { get; set; }

        public string? Every { get; set; }

        public bool Json { get; set; }

        public bool DryRun { get; set; }

        public bool Force { get; set; }

        public bool Items { get; set; }

        public bool Help { get; set; }

        public string? Error { get; set; }

        public Parsed Bad(string error)
        {
            Error = error;
            return this;
        }
    }
}

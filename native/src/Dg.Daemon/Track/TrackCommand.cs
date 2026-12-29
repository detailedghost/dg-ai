using System.Globalization;
using Dg.Core.Abstractions;
using Dg.Core.Daemon;
using Dg.Core.Output;
using Dg.Core.Paths;

namespace Dg.Daemon.Track;

public sealed class TrackCommand : ICommand
{
    private readonly IReadOnlyDictionary<string, string?> _env;
    private readonly OutputWriter _output;
    private readonly OutputWriter _error;
    private readonly TrackOutput _print;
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
        _print = new TrackOutput(output, error);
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
        var parsed = TrackArgs.Parse(args);
        if (parsed.Error is not null)
            return _print.Fail(parsed.Error);
        if (parsed.Help || parsed.Verb is null)
        {
            _print.Help();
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
                _ => _print.Fail($"unknown command \"{parsed.Verb}\""),
            };
        }
        catch (TrackStateException ex)
        {
            return _print.Fail(ex.Message);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            return _print.Fail("cancelled");
        }
    }

    private async Task<int> AddAsync(
        TrackStore store,
        ITrackScheduler scheduler,
        TrackArgs parsed,
        CancellationToken cancellationToken
    )
    {
        if (parsed.Positionals.Count != 1)
            return _print.Fail(
                "usage: dg track add <https-url> [--name NAME] [--to IDENTITY] [--every 5m] [--state DIR] [--json]"
            );
        if (!FeedUrls.TryCanonical(parsed.Positionals[0], out var uri, out var urlError))
            return _print.Fail(urlError!);
        if (parsed.ToSet && string.IsNullOrEmpty(parsed.To))
            return _print.Fail("--to needs an identity");
        if (parsed.To is not null && !IsIdentity(parsed.To))
            return _print.Fail("--to must be one daemon identity, such as sentinel");
        if (parsed.Name is not null && !IsName(parsed.Name))
            return _print.Fail("--name must be 1 to 80 characters");
        int? every = null;
        if (parsed.Every is not null)
        {
            if (!TryEvery(parsed.Every, out var seconds, out var everyError))
                return _print.Fail(everyError!);
            every = seconds;
        }
        TrackFeed? saved = null;
        var created = false;
        TrackJobOutcome? job = null;
        var jobEnabled = false;
        var code = await store
            .WithAsync(
                TrackLimits.LockWait,
                async (file, undo, ct) =>
                {
                    var existing = file.FindUrl(uri.AbsoluteUri);
                    created = existing is null;
                    var original = existing;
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
                    var retimed = !created && every is not null && original?.Job is not null;
                    if (parsed.ToSet || retimed)
                    {
                        (feed, job, jobEnabled) = await ScheduleAsync(
                                scheduler,
                                store,
                                original,
                                feed,
                                undo,
                                ct
                            )
                            .ConfigureAwait(false);
                        if (!created && job is { Ok: false })
                        {
                            if (original?.Job is not null && feed.Job is null)
                            {
                                saved = feed;
                                return (file.Replace(feed), 1);
                            }
                            saved = original;
                            return (null, 1);
                        }
                    }
                    saved = feed;
                    var next = created
                        ? file with
                        {
                            Feeds = file.Feeds.Add(feed),
                        }
                        : file.Replace(feed);
                    return (next, job is { Ok: false } ? 1 : 0);
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        if (saved is not null && code != 2 && (created || code == 0))
            _print.WriteAdd(saved, created, job, parsed.Json, jobEnabled);
        else if (job is { Ok: false, Detail: { } detail })
            _print.JobError("job was not added: " + detail);
        return Locked(code);
    }

    private async Task<int> ListAsync(
        TrackStore store,
        TrackArgs parsed,
        CancellationToken cancellationToken
    )
    {
        if (parsed.Positionals.Count != 0)
            return _print.Fail("usage: dg track list [--state DIR] [--json]");
        TrackFile? listed = null;
        var code = await store
            .WithAsync(
                TrackLimits.LockWait,
                (file, _, _) =>
                {
                    listed = file;
                    return Task.FromResult<(TrackFile?, int)>((null, 0));
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        if (listed is not null && code == 0)
            _print.WriteList(listed, parsed.Json);
        return Locked(code);
    }

    private async Task<int> RemoveAsync(
        TrackStore store,
        ITrackScheduler scheduler,
        TrackArgs parsed,
        CancellationToken cancellationToken
    )
    {
        if (parsed.Positionals.Count != 1)
            return _print.Fail("usage: dg track remove <id> [--to [IDENTITY]] [--state DIR] [--json]");
        var id = parsed.Positionals[0];
        TrackFeed? changed = null;
        var removed = false;
        string? jobError = null;
        var code = await store
            .WithAsync(
                TrackLimits.LockWait,
                async (file, undo, ct) =>
                {
                    var feed = file.Find(id);
                    if (feed is null)
                        throw new TrackStateException($"no feed {id}");
                    if (
                        parsed.ToSet
                        && parsed.To is not null
                        && !string.Equals(feed.To, parsed.To, StringComparison.Ordinal)
                    )
                        throw new TrackStateException($"feed {id} has no subscriber {parsed.To}");
                    TrackJobSpec? restore = null;
                    if (feed.Job is not null)
                    {
                        var enabled =
                            await scheduler.ReadEnabledAsync(feed.Job, ct).ConfigureAwait(false)
                            ?? false;
                        restore = Spec(feed.Job, feed, store, enabled);
                        var outcome = await scheduler
                            .RemoveAsync(feed.Job, ct)
                            .ConfigureAwait(false);
                        if (!outcome.Ok)
                        {
                            jobError = outcome.Detail ?? "the job was not removed";
                            return (null, 1);
                        }
                        undo.Run = token => RestoreAsync(scheduler, restore, token);
                        ct.ThrowIfCancellationRequested();
                    }
                    if (parsed.ToSet)
                    {
                        changed = feed with { To = null, Job = null };
                        removed = false;
                        return (file.Replace(changed), 0);
                    }
                    changed = feed;
                    removed = true;
                    return (file.Without(id), 0);
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        if (jobError is not null)
            _print.JobError("job was not removed: " + jobError);
        else if (changed is not null && code == 0)
            _print.WriteRemove(changed, removed, parsed.Json);
        return Locked(code);
    }

    private async Task<int> CheckAsync(
        TrackStore store,
        IFeedTransport transport,
        TrackArgs parsed,
        CancellationToken cancellationToken
    )
    {
        if (parsed.Positionals.Count > 1)
            return _print.Fail(
                "usage: dg track check [<id>] [--dry-run] [--force] [--items] [--state DIR] [--json]"
            );
        if (parsed.Items && parsed.Json)
            return _print.Fail("use one of --items and --json");
        var id = parsed.Positionals.Count == 0 ? null : parsed.Positionals[0];
        var engine = new TrackEngine(transport, _clock);
        TrackFile? snapshot = null;
        var read = await store
            .WithAsync(
                TimeSpan.Zero,
                (file, _, _) =>
                {
                    snapshot = file;
                    return Task.FromResult<(TrackFile?, int)>((null, 0));
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        if (read != 0 || snapshot is null)
            return Locked(read);
        var (checkedFile, checkedReport) = await engine
            .CheckAsync(snapshot, new TrackCheckOptions(id, parsed.Force), cancellationToken)
            .ConfigureAwait(false);
        TrackReport? report = checkedReport;
        var code = 0;
        if (!parsed.DryRun)
        {
            code = await store
                .WithAsync(
                    TrackLimits.LockWait,
                    (current, _, _) =>
                    {
                        var merged = MergeCheck(current, snapshot, checkedFile);
                        report = FilterReport(checkedReport, snapshot, current);
                        var write = File.Exists(store.FilePath) || merged.Feeds.Length > 0;
                        return Task.FromResult<(TrackFile?, int)>((write ? merged : null, 0));
                    },
                    cancellationToken
                )
                .ConfigureAwait(false);
        }
        if (report is not null && code == 0)
        {
            if (parsed.Items)
                _print.WriteItems(report, id is null);
            else
                _print.WriteCheck(report, parsed.Json, parsed.DryRun);
        }
        return Locked(code);
    }

    private int Locked(int code)
    {
        if (code != 2)
            return code;
        _print.Fail("the lock is held");
        return 2;
    }

    private static async Task<(TrackFeed Feed, TrackJobOutcome Outcome, bool Enabled)> ScheduleAsync(
        ITrackScheduler scheduler,
        TrackStore store,
        TrackFeed? original,
        TrackFeed feed,
        TrackUndo undo,
        CancellationToken cancellationToken
    )
    {
        var name = original?.Job ?? feed.Job ?? "track-" + feed.Id;
        if (!JobNames.IsJobName(name))
            return (
                feed with { Job = null },
                TrackJobOutcome.Failed($"\"{name}\" is not a job name"),
                false
            );
        if (feed.To is null)
        {
            if (original?.Job is null)
                return (feed with { Job = null }, TrackJobOutcome.Done(), false);
            var previousEnabled =
                await scheduler.ReadEnabledAsync(original.Job, cancellationToken)
                    .ConfigureAwait(false) ?? false;
            var previousClear = Spec(original.Job, original, store, previousEnabled);
            var cleared = await scheduler
                .RemoveAsync(original.Job, cancellationToken)
                .ConfigureAwait(false);
            if (!cleared.Ok)
                return (original, cleared, previousEnabled);
            undo.Run = token => RestoreAsync(scheduler, previousClear, token);
            cancellationToken.ThrowIfCancellationRequested();
            return (feed with { Job = null }, cleared, false);
        }
        var previous = original?.Job;
        TrackJobSpec? previousSpec = null;
        var enabled = false;
        if (previous is not null && original is not null)
        {
            enabled =
                await scheduler.ReadEnabledAsync(previous, cancellationToken).ConfigureAwait(false)
                ?? false;
            previousSpec = Spec(previous, original, store, enabled);
            var removed = await scheduler
                .RemoveAsync(previous, cancellationToken)
                .ConfigureAwait(false);
            if (!removed.Ok)
                return (original, removed, enabled);
            undo.Run = token => RestoreAsync(scheduler, previousSpec, token);
            cancellationToken.ThrowIfCancellationRequested();
        }
        var spec = Spec(name, feed, store, enabled);
        var added = await scheduler.AddAsync(spec, cancellationToken).ConfigureAwait(false);
        if (added.Ok)
        {
            undo.Run = previousSpec is null
                ? token => DropAsync(scheduler, name, token)
                : token => ReplaceAsync(scheduler, name, previousSpec, token);
            cancellationToken.ThrowIfCancellationRequested();
            return (feed with { Job = name }, added, enabled);
        }
        if (previousSpec is not null)
        {
            var restored = await scheduler
                .AddAsync(previousSpec, cancellationToken)
                .ConfigureAwait(false);
            if (restored.Ok)
            {
                undo.Run = null;
                return (original!, added, enabled);
            }
            undo.Run = null;
            return (
                original! with { Job = null },
                TrackJobOutcome.Failed(
                    (added.Detail ?? "the job was not added") + "; the previous job was not restored"
                ),
                false
            );
        }
        return (feed with { Job = null }, added, false);
    }

    private static TrackFile MergeCheck(TrackFile current, TrackFile snapshot, TrackFile checkedFile)
    {
        var merged = current;
        foreach (var fetched in checkedFile.Feeds)
        {
            var before = snapshot.Find(fetched.Id);
            var now = current.Find(fetched.Id);
            if (before is null || now is null)
                continue;
            if (
                !string.Equals(now.Url, before.Url, StringComparison.Ordinal)
                || now.FetchedAt != before.FetchedAt
            )
                continue;
            merged = merged.Replace(
                now with
                {
                    Name = before.Baselined ? now.Name : fetched.Name,
                    Etag = fetched.Etag,
                    LastModified = fetched.LastModified,
                    FetchedAt = fetched.FetchedAt,
                    Failures = fetched.Failures,
                    Baselined = fetched.Baselined,
                    Seen = fetched.Seen,
                }
            );
        }
        return merged with { LastCheckAt = checkedFile.LastCheckAt ?? current.LastCheckAt };
    }

    private static TrackReport FilterReport(TrackReport report, TrackFile snapshot, TrackFile current)
    {
        bool Keep(string id)
        {
            var before = snapshot.Find(id);
            var now = current.Find(id);
            return before is not null
                && now is not null
                && string.Equals(now.Url, before.Url, StringComparison.Ordinal)
                && now.FetchedAt == before.FetchedAt;
        }

        return report with
        {
            NewItems = [.. report.NewItems.Where(item => Keep(item.FeedId))],
            Baselined = [.. report.Baselined.Where(item => Keep(item.FeedId))],
            Unchanged = [.. report.Unchanged.Where(Keep)],
            Failed = [.. report.Failed.Where(item => Keep(item.FeedId))],
        };
    }

    private static async Task<string?> RestoreAsync(
        ITrackScheduler scheduler,
        TrackJobSpec spec,
        CancellationToken cancellationToken
    )
    {
        var outcome = await scheduler.AddAsync(spec, cancellationToken).ConfigureAwait(false);
        return outcome.Ok ? null : outcome.Detail ?? "the previous job was not restored";
    }

    private static async Task<string?> DropAsync(
        ITrackScheduler scheduler,
        string name,
        CancellationToken cancellationToken
    )
    {
        var outcome = await scheduler.RemoveAsync(name, cancellationToken).ConfigureAwait(false);
        return outcome.Ok ? null : outcome.Detail ?? "the job was not removed";
    }

    private static async Task<string?> ReplaceAsync(
        ITrackScheduler scheduler,
        string name,
        TrackJobSpec previous,
        CancellationToken cancellationToken
    )
    {
        var removed = await scheduler.RemoveAsync(name, cancellationToken).ConfigureAwait(false);
        if (!removed.Ok)
            return removed.Detail ?? "the rewritten job was not removed";
        var restored = await scheduler.AddAsync(previous, cancellationToken).ConfigureAwait(false);
        return restored.Ok ? null : restored.Detail ?? "the previous job was not restored";
    }

    private static TrackJobSpec Spec(
        string name,
        TrackFeed feed,
        TrackStore store,
        bool enabled
    ) =>
        new(
            name,
            TrackJson.EveryText(feed.EverySeconds),
            feed.To ?? "",
            store.Directory,
            [
                Environment.ProcessPath ?? "dg",
                "track",
                "check",
                feed.Id,
                "--items",
                "--state",
                store.Directory,
            ],
            enabled
        );

    private bool TryDirectory(string? state, out string directory)
    {
        if (state is not null)
        {
            try
            {
                directory = Path.GetFullPath(state);
                return true;
            }
            catch (Exception ex) when (ex is ArgumentException or NotSupportedException or PathTooLongException)
            {
                _print.Fail("--state needs a directory");
                directory = "";
                return false;
            }
        }
        var paths = DgPaths.Resolve(DgPathSeams.Current(_env));
        if (!paths.IsOk)
        {
            _print.Fail(paths.Error!.Message);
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
        if (milliseconds % 1000 != 0)
        {
            seconds = 0;
            error = "--every must be a whole number of seconds";
            return false;
        }
        if (milliseconds < TrackLimits.MinIntervalSeconds * 1000)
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
}

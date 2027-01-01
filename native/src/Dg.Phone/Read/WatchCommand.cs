using System.Text.RegularExpressions;
using Dg.Core.Abstractions;
using Dg.Phone.Cli;
using Dg.Phone.Files;

namespace Dg.Phone.Read;

internal sealed partial class WatchCommand(ReadSeams seams) : IPhoneVerb
{
    public const string WatchCutoffEnv = "DG_PHONE_WATCH_CUTOFF";
    private static readonly TimeSpan StaleHandoff = TimeSpan.FromHours(1);

    [GeneratedRegex("^watch-cutoff-[0-9a-f]{32}$")]
    private static partial Regex HandoffName();

    [GeneratedRegex("^[^\\r\\n]+$")]
    private static partial Regex HandedId();

    public async ValueTask<int> RunAsync(PhoneRun run, CancellationToken ct)
    {
        try
        {
            return await ReadHost.GuardAsync(run, () => WatchAsync(run, ct)).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            return 130;
        }
    }

    private void OfferBacklog(string phoneRoot, IReadOnlySet<string> seen)
    {
        if (!seen.All(static id => HandedId().IsMatch(id)))
            throw new ReadFailure("an unread message id cannot be passed to the fallback; run the command again without --new");
        DeleteStaleHandoffs(phoneRoot);
        var token = seams.HandoffToken();
        try
        {
            using var stream = new StreamWriter(new FileStream(Path.Join(phoneRoot, $"watch-cutoff-{token}"), PrivateFile.Options(FileMode.CreateNew)));
            foreach (var id in seen)
                stream.Write($"{id}\n");
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            throw new ReadFailure("could not pass the list of unread messages to the fallback; run the command again");
        }
        CoreHandoff.Offer(WatchCutoffEnv, $"v2:{token}");
    }

    private void DeleteStaleHandoffs(string phoneRoot)
    {
        try
        {
            foreach (var old in Directory.EnumerateFiles(phoneRoot, "watch-cutoff-*"))
            {
                if (HandoffName().IsMatch(Path.GetFileName(old)) && seams.Time.GetUtcNow() - File.GetLastWriteTimeUtc(old) > StaleHandoff)
                    File.Delete(old);
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    private async ValueTask<int> WatchAsync(PhoneRun run, CancellationToken ct)
    {
        var parsed = run.Parsed;
        var ext = ReadArgs.Extension(ReadArgs.Text(parsed, "as"), run.Home.Env);
        var seconds = ReadArgs.Seconds(ReadArgs.Text(parsed, "for"));
        using var db = ReadHost.Open(run.Home, seams.Time, prune: false);
        if (db is null)
            return ExitCodes.NotNative;
        var onlyNew = ReadArgs.Flag(parsed, "new");
        var loop = new WatchLoop(
            seams,
            db,
            ext,
            () =>
                SelfNames.Load(db, out var invalid) is { } self
                    ? new StoredLine(db, self, run.Home.Paths.PhoneRoot)
                    : throw new ReadFailure($"the phone database does not hold a valid nsec for key \"{invalid}\""),
            text => ReadHost.Write(run, text),
            onlyNew,
            ReadArgs.Flag(parsed, "untilMessage"),
            ReadArgs.Flag(parsed, "text")
        );
        if (await ReadHost.IsStaleAsync(seams, run, db, ct).ConfigureAwait(false) || SelfNames.Load(db, out _) is null)
        {
            if (loop.Skipped is { } seen)
                OfferBacklog(run.Home.Paths.PhoneRoot, seen);
            return ExitCodes.NotNative;
        }
        var feed = seams.Listen ? ListenerFeed.Start(run.Home.Paths.PhoneRoot, ct) : null;
        try
        {
            await loop.RunAsync(seconds, feed?.Frames, ct).ConfigureAwait(false);
        }
        finally
        {
            if (feed is not null)
                await feed.DisposeAsync().ConfigureAwait(false);
        }
        return 0;
    }
}

using Dg.Core.Abstractions;
using Dg.Phone.Cli;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Read;

internal sealed class WatchCommand(ReadSeams seams) : IPhoneVerb
{
    public async ValueTask<int> RunAsync(PhoneRun run, CancellationToken ct)
    {
        try
        {
            var parsed = run.Parsed;
            var ext = ReadArgs.Extension(ReadArgs.Text(parsed, "as"), run.Home.Env);
            var seconds = ReadArgs.Seconds(ReadArgs.Text(parsed, "for"));
            using var db = ReadHost.Open(run.Home, seams.Time);
            if (db is null || await ReadHost.IsStaleAsync(seams, run, db, ct).ConfigureAwait(false) || SelfNames.Load(db, out _) is null)
                return ExitCodes.NotNative;
            var loop = new WatchLoop(
                seams,
                db,
                ext,
                () =>
                    SelfNames.Load(db, out var invalid) is { } self
                        ? new StoredLine(db, self, run.Home.Paths.PhoneRoot)
                        : throw new ReadFailure($"the phone database does not hold a valid nsec for key \"{invalid}\""),
                text =>
                {
                    run.Output.Write(text);
                    run.Output.Flush();
                },
                ReadArgs.Flag(parsed, "new"),
                ReadArgs.Flag(parsed, "untilMessage")
            );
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
        catch (ReadFailure failure)
        {
            return ReadHost.Fail(run, failure);
        }
        catch (SqliteException e)
        {
            return ReadHost.Fail(run, new ReadFailure(e.Message));
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            return 130;
        }
    }
}

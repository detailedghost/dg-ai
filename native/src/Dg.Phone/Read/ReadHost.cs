using System.Text.Json;
using Dg.Core.Redact;
using Dg.Phone.Cli;
using Dg.Phone.Keys;
using Dg.Phone.Lifecycle;
using Dg.Phone.Listener;
using Dg.Phone.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Read;

internal static class ReadHost
{
    private const string ErrorPrefix = "dg agent: ";
    private const int SqliteBusy = 5;
    private const int SqliteLocked = 6;

    public static PhoneDb? Open(PhoneHome home, TimeProvider time, bool prune = true)
    {
        try
        {
            if (!File.Exists(PhoneDb.PathIn(home.Paths)))
                return null;
            return PhoneDb.Open(home.Paths, time, prune) is Opened opened ? opened.Db : null;
        }
        catch (Exception e)
            when (e is DllNotFoundException or TypeInitializationException or SqliteException or IOException or UnauthorizedAccessException or InvalidOperationException)
        {
            return null;
        }
    }

    public static async ValueTask<bool> IsStaleAsync(ReadSeams seams, PhoneRun run, PhoneDb db, CancellationToken ct)
    {
        if (PidFile.LivePid(run.Home.Paths) is null)
            return false;
        LoadedKeys loaded;
        try
        {
            loaded = await seams.Keys(run, db).LoadAllAsync(ct).ConfigureAwait(false);
        }
        catch (Exception e) when (e is not (OperationCanceledException or OutOfMemoryException))
        {
            return true;
        }
        if (loaded.Unreadable.Count > 0)
            return true;
        var pubs = new KeyPub[loaded.Keys.Count];
        for (var i = 0; i < pubs.Length; i++)
            pubs[i] = new KeyPub(loaded.Keys[i].Id, loaded.Keys[i].Pub);
        return StaleListener.Check(run.Home.Paths, run.Version, pubs);
    }

    private static ReadFailure Closed() => new("cannot write to stdout; messages not printed stay unread");

    public static void Write(PhoneRun run, string text)
    {
        run.Output.Strict.Write(text);
        run.Output.Strict.Flush();
    }

    public static void Print(PhoneRun run, string text)
    {
        try
        {
            Write(run, text);
        }
        catch (IOException)
        {
            throw Closed();
        }
    }

    /// <summary>Returns how many rows were printed. The rows that a spent budget leaves are unread again.</summary>
    public static int PrintTaken(Action<string> write, PhoneDb db, string? ext, List<TakenRow> taken, ReadSeams seams, TimeSpan? budget = null)
    {
        var started = seams.Time.GetTimestamp();
        var done = 0;
        try
        {
            for (; done < taken.Count; done++)
            {
                if (seams.Time.GetElapsedTime(started) >= budget)
                {
                    Release(db, ext, taken[done..], seams.ReleaseWait);
                    break;
                }
                var text = taken[done].Text;
                if (!Task.Run(() => write(text)).Wait(seams.PrintWait))
                    throw new IOException("the output did not drain");
            }
        }
        catch (Exception e) when (e is IOException or AggregateException { InnerException: IOException })
        {
            Release(db, ext, taken[done..], seams.ReleaseWait);
            throw Closed();
        }
        return done;
    }

    private static void Release(PhoneDb db, string? ext, List<TakenRow> rows, TimeSpan wait)
    {
        try
        {
            db.ReleaseUnread(ext, rows, wait);
        }
        catch (SqliteException e)
        {
            throw new ReadFailure($"cannot write to stdout; {rows.Count} not printed and could not be marked unread again: {e.Message}");
        }
    }

    public static bool IsBusy(SqliteException e) => e.SqliteErrorCode is SqliteBusy or SqliteLocked;

    public static async ValueTask<int> GuardAsync(PhoneRun run, Func<ValueTask<int>> read)
    {
        try
        {
            return await read().ConfigureAwait(false);
        }
        catch (ReadFailure failure)
        {
            return Fail(run, failure.Message);
        }
        catch (Exception e) when (e is PhoneStoreException or JsonException or SqliteException)
        {
            return Fail(run, Redaction.Text(e.Message));
        }
    }

    private static int Fail(PhoneRun run, string message)
    {
        try
        {
            run.Error.Write($"{ErrorPrefix}{message}\n");
            run.Error.Flush();
        }
        catch (IOException) { }
        return 1;
    }
}

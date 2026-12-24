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

    public static PhoneDb? Open(PhoneHome home, TimeProvider time)
    {
        try
        {
            if (!File.Exists(PhoneDb.PathIn(home.Paths)))
                return null;
            return PhoneDb.Open(home.Paths, time) is Opened opened ? opened.Db : null;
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

    public static ReadFailure Closed() => new("cannot write to stdout; messages not printed stay unread");

    public static void Print(PhoneRun run, string text)
    {
        try
        {
            run.Output.Write(text);
            run.Output.Flush();
        }
        catch (IOException)
        {
            throw Closed();
        }
    }

    public static void PrintTaken(PhoneRun run, PhoneDb db, string? ext, List<TakenRow> taken)
    {
        var done = 0;
        try
        {
            for (; done < taken.Count; done++)
            {
                run.Output.Write(taken[done].Text);
                run.Output.Flush();
            }
        }
        catch (IOException)
        {
            db.ReleaseUnread(ext, taken.Skip(done));
            throw Closed();
        }
    }

    public static bool IsBusy(SqliteException e) => e.SqliteErrorCode is SqliteBusy or SqliteLocked;

    public static int Fail(PhoneRun run, ReadFailure failure)
    {
        try
        {
            run.Error.Write($"{ErrorPrefix}{failure.Message}\n");
            run.Error.Flush();
        }
        catch (IOException) { }
        return 1;
    }
}

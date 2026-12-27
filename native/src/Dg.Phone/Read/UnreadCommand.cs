using Microsoft.Data.Sqlite;
using Dg.Core.Abstractions;
using Dg.Phone.Cli;

namespace Dg.Phone.Read;

internal sealed class UnreadCommand(ReadSeams seams) : IPhoneVerb
{
    public async ValueTask<int> RunAsync(PhoneRun run, CancellationToken ct)
    {
        try
        {
            var ext = ReadArgs.Extension(ReadArgs.Text(run.Parsed, "as"), run.Home.Env);
            using var db = ReadHost.Open(run.Home, seams.Time);
            if (db is null || await ReadHost.IsStaleAsync(seams, run, db, ct).ConfigureAwait(false) || SelfNames.Load(db, out _) is not { } self)
                return ExitCodes.NotNative;
            var line = new StoredLine(db, self, run.Home.Paths.PhoneRoot);
            var fields = new LineFields(false, false, false);
            var taken = db.TakeUnreadFor(ext, null, row => line.Build(row, fields) + "\n");
            ReadHost.PrintTaken(text => ReadHost.Write(run, text), db, ext, taken, seams.ReleaseWait);
            if (ext is null && WaitingLine.Build(db.WaitingByExtension()) is { } waiting)
                ReadHost.Print(run, waiting + "\n");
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
    }
}

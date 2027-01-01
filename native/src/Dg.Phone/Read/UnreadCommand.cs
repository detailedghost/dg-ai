using Dg.Core.Abstractions;
using Dg.Phone.Cli;

namespace Dg.Phone.Read;

internal sealed class UnreadCommand(ReadSeams seams) : IPhoneVerb
{
    public ValueTask<int> RunAsync(PhoneRun run, CancellationToken ct) => ReadHost.GuardAsync(run, () => ReadAsync(run, ct));

    private async ValueTask<int> ReadAsync(PhoneRun run, CancellationToken ct)
    {
        var ext = ReadArgs.Extension(ReadArgs.Text(run.Parsed, "as"), run.Home.Env);
        using var db = ReadHost.Open(run.Home, seams.Time);
        if (db is null || await ReadHost.IsStaleAsync(seams, run, db, ct).ConfigureAwait(false) || SelfNames.Load(db, out _) is not { } self)
            return ExitCodes.NotNative;
        var line = new StoredLine(db, self, run.Home.Paths.PhoneRoot);
        var text = ReadArgs.Flag(run.Parsed, "text");
        var fields = text ? new LineFields(true, false, false, true) : new LineFields(false, false, false);
        var taken = db.TakeUnreadFor(ext, null, row => line.Build(row, fields) + "\n");
        ReadHost.PrintTaken(output => ReadHost.Write(run, output), db, ext, taken, seams);
        if (ext is null && WaitingLine.Build(db.WaitingByExtension(), text) is { } waiting)
            ReadHost.PrintBounded(run, waiting + "\n", seams.PrintWait);
        return 0;
    }
}

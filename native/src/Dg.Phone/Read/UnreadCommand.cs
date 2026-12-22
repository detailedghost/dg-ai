using System.Text;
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
            var output = new StringBuilder();
            foreach (var row in db.TakeUnreadFor(ext))
                output.Append(line.Build(row, fields)).Append('\n');
            if (ext is null && WaitingLine.Build(db.WaitingByExtension()) is { } waiting)
                output.Append(waiting).Append('\n');
            run.Output.Write(output.ToString());
            run.Output.Flush();
            return 0;
        }
        catch (ReadFailure failure)
        {
            return ReadHost.Fail(run, failure);
        }
    }
}

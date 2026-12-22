using Dg.Core.Abstractions;
using Dg.Phone.Cli;
using Dg.Phone.Receive;
using Dg.Phone.Store;
using System.Text;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Read;

internal sealed class MessagesCommand(ReadSeams seams) : IPhoneVerb
{
    public ValueTask<int> RunAsync(PhoneRun run, CancellationToken ct)
    {
        try
        {
            return ValueTask.FromResult(Run(run));
        }
        catch (ReadFailure failure)
        {
            return ValueTask.FromResult(ReadHost.Fail(run, failure));
        }
        catch (SqliteException e)
        {
            return ValueTask.FromResult(ReadHost.Fail(run, new ReadFailure(e.Message)));
        }
    }

    private int Run(PhoneRun run)
    {
        var parsed = run.Parsed;
        var ext = ReadArgs.Extension(ReadArgs.Text(parsed, "as"), run.Home.Env);
        if (ReadArgs.Count(ReadArgs.Text(parsed, "count")) is not { } limit)
            return ExitCodes.NotNative;
        using var db = ReadHost.Open(run.Home, seams.Time);
        if (db is null || SelfNames.Load(db, out _) is not { } self)
            return ExitCodes.NotNative;
        var line = new StoredLine(db, self, run.Home.Paths.PhoneRoot);
        var fields = new LineFields(true, true, ReadArgs.Flag(parsed, "meta"));
        var handle = parsed.Arguments.Count > 0 ? parsed.Arguments[0] : null;
        var output = new StringBuilder();
        if (handle is not null && handle.StartsWith('#'))
        {
            var group = ParseGroup(handle);
            var thread = db.GetThreadByHandle(group) ?? throw new ReadFailure($"no group {group}");
            Append(output, line, db.RecentMessages(limit, null, thread.Id, ext), fields);
            return Write(run, output);
        }
        string? npub = null;
        if (handle is not null)
        {
            var name = Contact(handle);
            npub = (PhoneStore.FindContactByHandle(db, name) ?? throw new ReadFailure($"no contact +{name}")).Npub;
        }
        Append(output, line, db.RecentMessages(limit, npub, null, ext), fields);
        if (ext is null && WaitingLine.Build(db.WaitingByExtension()) is { } waiting)
            output.Append(waiting).Append('\n');
        return Write(run, output);
    }

    private static void Append(StringBuilder output, StoredLine line, List<MessageRow> rows, LineFields fields)
    {
        foreach (var row in rows)
            output.Append(line.Build(row, fields)).Append('\n');
    }

    private static int Write(PhoneRun run, StringBuilder output)
    {
        ReadHost.Print(run, output.ToString());
        return 0;
    }

    private static string ParseGroup(string value)
    {
        var body = value[1..];
        return HandleRules.IsHandle(body)
            ? value
            : throw new ReadFailure($"a group handle must be # then 1-32 lowercase letters, digits, or dashes, got \"{value}\"");
    }

    private static string Contact(string value)
    {
        var slash = value.IndexOf('/');
        var target = slash < 0 ? value : value[..slash];
        if (slash >= 0)
            ReadArgs.Assert(value[(slash + 1)..], "an extension");
        return target.StartsWith('+') ? target[1..] : target;
    }
}

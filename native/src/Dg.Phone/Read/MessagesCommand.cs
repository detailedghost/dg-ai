using Dg.Core.Abstractions;
using Dg.Phone.Cli;
using Dg.Phone.Receive;
using Dg.Phone.Store;

namespace Dg.Phone.Read;

internal sealed class MessagesCommand(ReadSeams seams) : IPhoneVerb
{
    public ValueTask<int> RunAsync(PhoneRun run, CancellationToken ct) =>
        ReadHost.GuardAsync(run, () => ValueTask.FromResult(Run(run)));

    private int Run(PhoneRun run)
    {
        var parsed = run.Parsed;
        var ext = ReadArgs.Extension(ReadArgs.Text(parsed, "as"), run.Home.Env);
        if (ReadArgs.Count(ReadArgs.Text(parsed, "count")) is not { } limit)
            return ExitCodes.NotNative;
        var filter = ReadArgs.Filter(parsed, seams.Time.GetUtcNow().ToUnixTimeSeconds());
        using var db = ReadHost.Open(run.Home, seams.Time);
        if (db is null || SelfNames.Load(db, out _) is not { } self)
            return ExitCodes.NotNative;
        if (ReadArgs.Text(parsed, "from") is { } from)
            filter = From(db, from, filter);
        var line = new StoredLine(db, self, run.Home.Paths.PhoneRoot);
        var text = ReadArgs.Flag(parsed, "text");
        var fields = new LineFields(true, true, ReadArgs.Flag(parsed, "meta"), text);
        var handle = parsed.Arguments.Count > 0 ? parsed.Arguments[0] : null;
        if (handle is not null && handle.StartsWith('#'))
        {
            var group = ParseGroup(handle);
            var thread = db.GetThreadByHandle(group) ?? throw new ReadFailure($"no group {group}");
            Print(run, line, db.RecentMessages(limit, null, thread.Id, ext, filter), fields);
            return 0;
        }
        string? npub = null;
        if (handle is not null)
        {
            var name = Contact(handle);
            npub = (PhoneStore.FindContactByHandle(db, name) ?? throw new ReadFailure($"no contact +{name}")).Npub;
        }
        Print(run, line, db.RecentMessages(limit, npub, null, ext, filter), fields);
        if (ext is null && WaitingLine.Build(db.WaitingByExtension(), text) is { } waiting)
            ReadHost.Print(run, waiting + "\n");
        return 0;
    }

    private static MessageFilter From(PhoneDb db, string value, MessageFilter filter)
    {
        if (value.StartsWith('#'))
            throw new ReadFailure($"--from takes a contact, got \"{value}\"");
        var slash = value.IndexOf('/');
        var name = Contact(value);
        var contact = PhoneStore.FindContactByHandle(db, name) ?? throw new ReadFailure($"no contact +{name}");
        return filter with { Sender = contact.Npub, PeerExt = slash < 0 ? null : value[(slash + 1)..] };
    }

    private static void Print(PhoneRun run, StoredLine line, List<MessageRow> rows, LineFields fields)
    {
        foreach (var row in rows)
            ReadHost.Print(run, line.Build(row, fields) + "\n");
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

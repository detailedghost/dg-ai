using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Dg.Phone.Crypto;
using Dg.Phone.Store;

namespace Dg.Phone.Read;

internal readonly record struct LineFields(bool Direction, bool Read, bool Meta, bool Text = false);

internal sealed partial class StoredLine(PhoneDb db, IReadOnlyDictionary<string, string> self, string phoneRoot)
{
    private const int LabelChars = 16;
    private const int HandleChars = 8;
    private const string BodyIndent = "  ";
    private const long MaxTime = 253_402_300_799;
    private string? _ownName;

    private string OwnName => _ownName ??= PhoneStore.ResolvedSelfName(db);

    [GeneratedRegex("[\\u0000-\\u0008\\u000A-\\u001F\\u007F-\\u009F\\u061C\\u200E\\u200F\\u2028-\\u202E\\u2066-\\u2069]")]
    private static partial Regex Unsafe();

    [GeneratedRegex("\\r\\n|[\\n\\r\\u2028\\u2029]")]
    private static partial Regex Break();

    public string Build(MessageRow row, LineFields fields)
    {
        if (fields.Text)
            return BuildText(row, fields.Meta);
        var builder = new StringBuilder(row.Text.Length + 256);
        builder.Append("{\"id\":");
        EventId.AppendString(builder, row.Id);
        builder.Append(",\"ts\":").Append(row.Ts.ToString(CultureInfo.InvariantCulture));
        if (fields.Direction)
        {
            builder.Append(",\"direction\":");
            EventId.AppendString(builder, row.Direction);
        }
        if (row.ThreadId is { Length: > 0 } threadId)
            AppendThread(builder, row, threadId, fields);
        else
            AppendDirect(builder, row, fields);
        return builder.Append('}').ToString();
    }

    private void AppendDirect(StringBuilder builder, MessageRow row, LineFields fields)
    {
        builder.Append(",\"handle\":");
        if (PhoneStore.FindContactByNpub(db, row.Contact) is { } contact)
            EventId.AppendString(builder, ExtHandle($"+{contact.Handle}", row.PeerExt));
        else
            builder.Append("null");
        builder.Append(",\"from\":");
        EventId.AppendString(builder, row.Sender);
        AppendExt(builder, row);
        if (!fields.Meta)
        {
            builder.Append(",\"text\":");
            EventId.AppendString(builder, row.Text);
        }
        AppendTail(builder, row, fields);
    }

    private void AppendThread(StringBuilder builder, MessageRow row, string threadId, LineFields fields)
    {
        var (thread, label) = ThreadLabels(row, threadId);
        builder.Append(",\"thread\":");
        EventId.AppendString(builder, thread);
        builder.Append(",\"handle\":");
        EventId.AppendString(builder, label);
        builder.Append(",\"from\":");
        EventId.AppendString(builder, row.Sender);
        AppendExt(builder, row);
        if (!fields.Meta)
        {
            builder.Append(",\"text\":");
            EventId.AppendString(builder, row.Text);
            builder.Append(",\"line\":");
            EventId.AppendString(builder, $"[{thread}] {label}: {row.Text}");
        }
        AppendTail(builder, row, fields);
    }

    private string BuildText(MessageRow row, bool meta)
    {
        string who;
        if (row.ThreadId is { Length: > 0 } threadId)
        {
            var (thread, label) = ThreadLabels(row, threadId);
            who = $"{thread} {label}";
        }
        else
            who = PhoneStore.FindContactByNpub(db, row.Contact) is { } contact ? ExtHandle($"+{contact.Handle}", row.PeerExt) : row.Contact;
        var header = new StringBuilder(UtcTime(row.Ts))
            .Append(' ')
            .Append(row.Direction)
            .Append(' ')
            .Append(who);
        if (row.Call != 0)
            header.Append(" (call)");
        if (row.Sender == PhoneDb.SystemSender)
            header.Append(" (system)");
        var builder = new StringBuilder(row.Text.Length + 128).Append(Clean(header.ToString()));
        if (meta)
            return builder.Append('\n').ToString();
        foreach (var line in Break().Split(row.Text))
            builder.Append('\n').Append(BodyIndent).Append(Clean(line));
        if (row.Direction == "in" && ImageFiles.Read(row.File) is { } file)
            builder.Append('\n').Append(BodyIndent).Append(Clean($"file: {Path.Join(phoneRoot, PhoneDb.FilesDir, file.Name)} ({file.Type}, untrusted)"));
        return builder.Append('\n').ToString();
    }

    private static string UtcTime(long ts)
    {
        if (ts is < 0 or > MaxTime)
            return ts.ToString(CultureInfo.InvariantCulture);
        return DateTimeOffset.FromUnixTimeSeconds(ts).UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);
    }

    private static string Clean(string text) => Unsafe().Replace(text, " ");

    private (string Thread, string Label) ThreadLabels(MessageRow row, string threadId)
    {
        var thread = db.GetThread(threadId)?.Handle ?? $"#{threadId[..Math.Min(HandleChars, threadId.Length)]}";
        var contact = PhoneStore.FindContactByNpub(db, row.Sender);
        var own = self.GetValueOrDefault(row.Sender) ?? (row.Direction == "out" ? OwnName : null);
        return (thread, ExtHandle(SenderLabel(row.Sender, contact?.Handle, own), row.PeerExt));
    }

    private static void AppendExt(StringBuilder builder, MessageRow row)
    {
        if (row.Ext is { Length: > 0 } ext)
        {
            builder.Append(",\"ext\":");
            EventId.AppendString(builder, ext);
        }
        if (row is { Direction: "in", PeerExt: { Length: > 0 } peer })
        {
            builder.Append(",\"from_ext\":");
            EventId.AppendString(builder, peer);
        }
    }

    private void AppendTail(StringBuilder builder, MessageRow row, LineFields fields)
    {
        if (!fields.Meta && row.Direction == "in" && ImageFiles.Read(row.File) is { } file)
        {
            builder.Append(",\"file\":{\"path\":");
            EventId.AppendString(builder, Path.Join(phoneRoot, PhoneDb.FilesDir, file.Name));
            builder.Append(",\"type\":");
            EventId.AppendString(builder, file.Type);
            builder
                .Append(",\"size\":")
                .Append(file.Size.ToString(CultureInfo.InvariantCulture))
                .Append(",\"sha256\":");
            EventId.AppendString(builder, file.Sha256);
            builder.Append(",\"untrusted\":true}");
        }
        if (fields.Read)
            builder.Append(",\"read\":").Append(row.ReadAt is null ? "false" : "true");
        if (row.Direction == "out")
            builder.Append(",\"delivered\":").Append(row.DeliveredAt is null ? "false" : "true");
        if (row.Call != 0)
            builder.Append(",\"call\":true");
        if (row.Sender == PhoneDb.SystemSender)
            builder.Append(",\"system\":true");
    }

    private static string ExtHandle(string handle, string? ext) => string.IsNullOrEmpty(ext) ? handle : $"{handle}/{ext}";

    private static string SenderLabel(string npub, string? contactHandle, string? selfHandle)
    {
        if (selfHandle is not null)
            return WithPlus(selfHandle);
        if (!string.IsNullOrEmpty(contactHandle))
            return WithPlus(contactHandle);
        return npub[..Math.Min(LabelChars, npub.Length)];
    }

    private static string WithPlus(string handle) => handle.StartsWith('+') ? handle : $"+{handle}";
}

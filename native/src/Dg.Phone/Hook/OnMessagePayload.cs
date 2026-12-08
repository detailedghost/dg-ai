using System.Globalization;
using System.Text;
using Dg.Phone.Crypto;
using Dg.Phone.Store;

namespace Dg.Phone.Hook;

internal static class OnMessagePayload
{
    private const int LabelChars = 16;
    private const int HandleChars = 8;

    public static string Build(PhoneDb db, MessageRow row, string phoneRoot)
    {
        var builder = new StringBuilder(row.Text.Length + 256);
        if (row.ThreadId is { Length: > 0 } threadId)
            AppendThread(builder, db, row, threadId, phoneRoot);
        else
            AppendDirect(builder, db, row, phoneRoot);
        return builder.ToString();
    }

    private static void AppendDirect(StringBuilder builder, PhoneDb db, MessageRow row, string phoneRoot)
    {
        var handle = PhoneStore.FindContactByNpub(db, row.Contact)?.Handle ?? "";
        AppendHead(builder, row, row.Sender);
        builder.Append(",\"handle\":");
        EventId.AppendString(builder, WireHandle(handle));
        builder.Append(",\"text\":");
        EventId.AppendString(builder, row.Text);
        if (row.Call != 0)
            builder.Append(",\"call\":true");
        AppendFile(builder, row, phoneRoot);
        if (row.Ext is { Length: > 0 } ext)
        {
            builder.Append(",\"ext\":");
            EventId.AppendString(builder, ext);
        }
        AppendFromExt(builder, row);
        builder.Append('}');
    }

    private static void AppendThread(
        StringBuilder builder,
        PhoneDb db,
        MessageRow row,
        string threadId,
        string phoneRoot
    )
    {
        var thread = db.GetThread(threadId)?.Handle
            ?? $"#{threadId[..Math.Min(HandleChars, threadId.Length)]}";
        var label = SenderLabel(row.Sender, PhoneStore.FindContactByNpub(db, row.Sender)?.Handle);
        AppendHead(builder, row, row.Sender);
        builder.Append(",\"handle\":");
        EventId.AppendString(builder, thread);
        builder.Append(",\"sender\":");
        EventId.AppendString(builder, label);
        builder.Append(",\"thread\":");
        EventId.AppendString(builder, thread);
        builder.Append(",\"text\":");
        EventId.AppendString(builder, row.Text);
        builder.Append(",\"line\":");
        EventId.AppendString(builder, $"[{thread}] {label}: {row.Text}");
        AppendFile(builder, row, phoneRoot);
        AppendFromExt(builder, row);
        builder.Append('}');
    }

    private static void AppendHead(StringBuilder builder, MessageRow row, string from)
    {
        builder.Append("{\"id\":");
        EventId.AppendString(builder, row.Id);
        builder
            .Append(",\"ts\":")
            .Append(row.Ts.ToString(CultureInfo.InvariantCulture))
            .Append(",\"from\":");
        EventId.AppendString(builder, from);
    }

    private static void AppendFile(StringBuilder builder, MessageRow row, string phoneRoot)
    {
        if (row.Direction != "in" || ImageFiles.Read(row.File) is not { } file)
            return;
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

    private static void AppendFromExt(StringBuilder builder, MessageRow row)
    {
        if (row.PeerExt is not { Length: > 0 } peer)
            return;
        builder.Append(",\"from_ext\":");
        EventId.AppendString(builder, peer);
    }

    private static string WireHandle(string handle) =>
        handle.Length == 0 || handle[0] == '+' ? handle : $"+{handle}";

    private static string SenderLabel(string npub, string? contactHandle) =>
        contactHandle is { Length: > 0 }
            ? WireHandle(contactHandle)
            : npub[..Math.Min(LabelChars, npub.Length)];
}

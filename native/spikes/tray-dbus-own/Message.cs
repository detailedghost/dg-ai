namespace Dg.Spikes.OwnDBus;

public enum MessageKind : byte
{
    Call = 1,
    Return = 2,
    Error = 3,
    Signal = 4,
}

public sealed record Message(
    MessageKind Kind,
    uint Serial,
    string? Path,
    string? Interface,
    string? Member,
    string? ErrorName,
    uint? ReplySerial,
    string? Destination,
    string? Sender,
    string Signature,
    byte[] Body,
    byte Flags = 0
)
{
    public const byte NoReplyExpected = 1;

    public Message ReplyTo(string signature, byte[] body) =>
        new(MessageKind.Return, 0, null, null, null, null, Serial, Sender, null, signature, body);

    public DBusReader BodyReader() => new(Body);

    public byte[] Encode()
    {
        var w = new DBusWriter();
        w.Byte((byte)'l');
        w.Byte((byte)Kind);
        w.Byte(Flags);
        w.Byte(1);
        w.UInt32((uint)Body.Length);
        w.UInt32(Serial);
        var fields = w.BeginArray(8);
        Field(w, 1, "o", Path);
        Field(w, 2, "s", Interface);
        Field(w, 3, "s", Member);
        Field(w, 4, "s", ErrorName);
        if (ReplySerial is { } reply)
        {
            w.Align(8);
            w.Byte(5);
            w.Signature("u");
            w.UInt32(reply);
        }
        Field(w, 6, "s", Destination);
        if (Signature.Length > 0)
        {
            w.Align(8);
            w.Byte(8);
            w.Signature("g");
            w.Signature(Signature);
        }
        w.EndArray(fields);
        w.Align(8);
        w.Bytes(Body);
        return w.Span.ToArray();
    }

    public static Message Decode(ReadOnlySpan<byte> data)
    {
        var r = new DBusReader(data);
        r.Byte();
        var kind = (MessageKind)r.Byte();
        var flags = r.Byte();
        r.Byte();
        var bodyLength = (int)r.UInt32();
        var serial = r.UInt32();
        var fieldsLength = (int)r.UInt32();
        r.Align(8);
        var end = r.Position + fieldsLength;
        string? path = null,
            iface = null,
            member = null,
            errorName = null,
            destination = null,
            sender = null;
        uint? replySerial = null;
        var signature = "";
        while (r.Position < end)
        {
            r.Align(8);
            var code = r.Byte();
            var type = r.Signature();
            switch (code)
            {
                case 1:
                    path = r.String();
                    break;
                case 2:
                    iface = r.String();
                    break;
                case 3:
                    member = r.String();
                    break;
                case 4:
                    errorName = r.String();
                    break;
                case 5:
                    replySerial = r.UInt32();
                    break;
                case 6:
                    destination = r.String();
                    break;
                case 7:
                    sender = r.String();
                    break;
                case 8:
                    signature = r.Signature();
                    break;
                default:
                    if (type is "u")
                    {
                        r.UInt32();
                    }
                    break;
            }
        }
        var bodyStart = (end + 7) & ~7;
        return new Message(kind, serial, path, iface, member, errorName, replySerial, destination, sender, signature, data.Slice(bodyStart, bodyLength).ToArray(), flags);
    }

    private static void Field(DBusWriter w, byte code, string type, string? value)
    {
        if (value is null)
        {
            return;
        }
        w.Align(8);
        w.Byte(code);
        w.Signature(type);
        w.String(value);
    }
}

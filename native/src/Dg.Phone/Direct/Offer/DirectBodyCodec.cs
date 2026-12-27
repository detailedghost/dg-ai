using System.Buffers;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Dg.Phone.Receive;

namespace Dg.Phone.Direct.Offer;

public static class DirectBodyCodec
{
    public const int Version = 1;
    public const int MaxChars = 4096;
    public const int MaxCandidates = 8;
    public const int MaxAddressLength = 64;
    public const int MaxDepth = 4;
    public const int MinSidLength = 16;
    public const int MaxSidLength = 64;

    [Flags]
    private enum Field
    {
        None = 0,
        V = 1,
        Op = 2,
        Sid = 4,
        Exp = 8,
        Fp = 16,
        T0 = 32,
        Cand = 64,
    }

    private sealed class Draft
    {
        public Field Seen;
        public long Version;
        public DirectOp? Op;
        public string? Sid;
        public string? Fp;
        public long Exp;
        public long? T0;
        public int RawCandidates;
        public bool Malformed;
        public bool VersionBad;
        public List<DirectCandidate> Kept { get; } = [];
    }

    public static DirectParse Parse(string? body)
    {
        if (body is null)
            return new DirectParse(DirectParseStatus.Malformed);
        if (body.Length > MaxChars)
            return new DirectParse(DirectParseStatus.TooLarge);
        try
        {
            return Read(Encoding.UTF8.GetBytes(body));
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException)
        {
            return new DirectParse(DirectParseStatus.Malformed);
        }
    }

    /// <exception cref="ArgumentException">The body breaks a wire limit that <see cref="Parse"/> enforces.</exception>
    public static string Encode(DirectBody body)
    {
        ArgumentNullException.ThrowIfNull(body);
        var buffer = new ArrayBufferWriter<byte>(256);
        using (
            var writer = new Utf8JsonWriter(
                buffer,
                new JsonWriterOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }
            )
        )
        {
            writer.WriteStartObject();
            writer.WriteNumber("v", Version);
            writer.WriteString("op", OpName(body.Op));
            writer.WriteString("sid", body.Sid);
            writer.WriteNumber("exp", body.Exp);
            writer.WriteString("fp", body.Fp);
            if (body.T0 is { } t0)
                writer.WriteNumber("t0", t0);
            writer.WriteStartArray("cand");
            foreach (var candidate in body.Candidates)
            {
                writer.WriteStartObject();
                writer.WriteString("tr", "tcp");
                writer.WriteString("k", KindName(candidate.Kind));
                writer.WriteString("a", DirectAddress.Format(candidate.Endpoint));
                writer.WriteEndObject();
            }
            writer.WriteEndArray();
            writer.WriteEndObject();
        }
        var text = Encoding.UTF8.GetString(buffer.WrittenSpan);
        if (Parse(text).Body is not { } sent || !sent.Candidates.SequenceEqual(body.Candidates))
            throw new ArgumentException("A peer would refuse this direct body or drop a candidate.", nameof(body));
        return text;
    }

    private static DirectParse Read(ReadOnlySpan<byte> utf8)
    {
        var reader = new Utf8JsonReader(utf8, new JsonReaderOptions { MaxDepth = MaxDepth });
        if (!reader.Read() || reader.TokenType != JsonTokenType.StartObject)
            return new DirectParse(DirectParseStatus.Malformed);
        var draft = new Draft();
        while (reader.Read() && reader.TokenType == JsonTokenType.PropertyName)
        {
            var field = FieldOf(reader.GetString());
            if (field != Field.None && (draft.Seen & field) != 0)
                return new DirectParse(DirectParseStatus.Malformed);
            draft.Seen |= field;
            reader.Read();
            if (field is Field.None)
                reader.Skip();
            else if (field is not Field.Cand && reader.TokenType is JsonTokenType.StartObject or JsonTokenType.StartArray)
            {
                reader.Skip();
                draft.Malformed = true;
            }
            else
                Apply(ref reader, field, draft);
        }
        if (reader.TokenType != JsonTokenType.EndObject || reader.Read())
            return new DirectParse(DirectParseStatus.Malformed);
        return Judge(draft);
    }

    private static void Apply(ref Utf8JsonReader reader, Field field, Draft draft)
    {
        var isString = reader.TokenType == JsonTokenType.String;
        switch (field)
        {
            case Field.V:
                draft.VersionBad = !TryNumber(ref reader, out draft.Version);
                break;
            case Field.Exp:
                draft.Malformed |= !TryNumber(ref reader, out draft.Exp);
                break;
            case Field.T0:
                if (TryNumber(ref reader, out var at) && at >= 0)
                    draft.T0 = at;
                else
                    draft.Malformed = true;
                break;
            case Field.Op:
                draft.Op = isString ? OpOf(reader.GetString()) : null;
                draft.Malformed |= draft.Op is null;
                break;
            case Field.Sid:
                draft.Sid = isString ? reader.GetString() : null;
                break;
            case Field.Fp:
                draft.Fp = isString ? reader.GetString() : null;
                break;
            case Field.Cand:
                draft.Malformed |=
                    reader.TokenType != JsonTokenType.StartArray || !ReadCandidates(ref reader, draft);
                break;
        }
    }

    private static DirectParse Judge(Draft draft)
    {
        if ((draft.Seen & Field.V) == 0)
            return new DirectParse(DirectParseStatus.Malformed);
        if (draft.VersionBad)
            return new DirectParse(DirectParseStatus.Malformed);
        if (draft.Version != Version)
            return new DirectParse(DirectParseStatus.UnknownVersion);
        const Field Required = Field.Op | Field.Sid | Field.Exp | Field.Fp;
        if (draft.Malformed || (draft.Seen & Required) != Required || draft.Op is not { } op)
            return new DirectParse(DirectParseStatus.Malformed);
        if (!IsSid(draft.Sid))
            return new DirectParse(DirectParseStatus.BadSid);
        if (!HandleRules.IsHex64(draft.Fp))
            return new DirectParse(DirectParseStatus.BadFp);
        if (draft.RawCandidates > MaxCandidates)
            return new DirectParse(DirectParseStatus.TooManyCandidates);
        return new DirectParse(
            DirectParseStatus.Ok,
            new DirectBody(op, draft.Sid!, draft.Exp, draft.Fp!, draft.T0, draft.Kept)
        );
    }

    private static bool TryNumber(ref Utf8JsonReader reader, out long value)
    {
        value = 0;
        return reader.TokenType == JsonTokenType.Number && reader.TryGetInt64(out value);
    }

    private static bool ReadCandidates(ref Utf8JsonReader reader, Draft draft)
    {
        while (reader.Read() && reader.TokenType != JsonTokenType.EndArray)
        {
            if (reader.TokenType != JsonTokenType.StartObject)
                return false;
            draft.RawCandidates++;
            if (draft.RawCandidates > MaxCandidates)
                reader.Skip();
            else if (ReadCandidate(ref reader) is { } candidate)
                draft.Kept.Add(candidate);
        }
        return reader.TokenType == JsonTokenType.EndArray;
    }

    private static DirectCandidate? ReadCandidate(ref Utf8JsonReader reader)
    {
        string? tr = null,
            k = null,
            a = null;
        var seen = 0;
        var duplicate = false;
        while (reader.Read() && reader.TokenType == JsonTokenType.PropertyName)
        {
            var name = reader.GetString();
            reader.Read();
            var slot = name switch
            {
                "tr" => 1,
                "k" => 2,
                "a" => 4,
                _ => 0,
            };
            if (slot != 0 && (seen & slot) != 0)
                duplicate = true;
            seen |= slot;
            if (slot != 0 && reader.TokenType == JsonTokenType.String)
            {
                var value = reader.GetString();
                if (slot == 1)
                    tr = value;
                else if (slot == 2)
                    k = value;
                else
                    a = value;
            }
            else
                reader.Skip();
        }
        return !duplicate && tr == "tcp" && KindOf(k) is { } kind && DirectAddress.TryParse(a, out var endpoint)
            ? new DirectCandidate(DirectTransport.Tcp, kind, endpoint)
            : null;
    }

    private static Field FieldOf(string? name) =>
        name switch
        {
            "v" => Field.V,
            "op" => Field.Op,
            "sid" => Field.Sid,
            "exp" => Field.Exp,
            "fp" => Field.Fp,
            "t0" => Field.T0,
            "cand" => Field.Cand,
            _ => Field.None,
        };

    private static bool IsSid(string? value)
    {
        if (
            value is null
            || value.Length is < MinSidLength or > MaxSidLength
            || value.Length % 2 != 0
        )
            return false;
        foreach (var c in value)
        {
            if (!(c is >= '0' and <= '9' or >= 'a' and <= 'f'))
                return false;
        }
        return true;
    }

    private static DirectOp? OpOf(string? name) =>
        name switch
        {
            "offer" => DirectOp.Offer,
            "answer" => DirectOp.Answer,
            "close" => DirectOp.Close,
            _ => null,
        };

    public static string OpName(DirectOp op) =>
        op switch
        {
            DirectOp.Offer => "offer",
            DirectOp.Answer => "answer",
            DirectOp.Close => "close",
            _ => throw new ArgumentOutOfRangeException(nameof(op)),
        };

    private static DirectKind? KindOf(string? name) =>
        name switch
        {
            "lan" => DirectKind.Lan,
            "v6" => DirectKind.V6,
            "srflx" => DirectKind.Srflx,
            "guess" => DirectKind.Guess,
            "map" => DirectKind.Map,
            _ => null,
        };

    private static string KindName(DirectKind kind) =>
        kind switch
        {
            DirectKind.Lan => "lan",
            DirectKind.V6 => "v6",
            DirectKind.Srflx => "srflx",
            DirectKind.Guess => "guess",
            DirectKind.Map => "map",
            _ => throw new ArgumentOutOfRangeException(nameof(kind)),
        };
}

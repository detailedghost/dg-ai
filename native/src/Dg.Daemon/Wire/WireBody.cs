using Dg.Core.Json;

namespace Dg.Daemon.Wire;

/// <summary>A relay frame body that passed its feature validator; <c>Range</c> is the checked member.</summary>
public readonly record struct RelayFrameCheck(string RequestId, bool Ok, Range Range);

internal delegate string? FieldCheck(scoped PwExtField value);

internal delegate string? FrameCheck(scoped RequestFields frame, string path);

internal static class WireBody
{
    private static readonly byte[] JsonWhiteSpace = " \t\n\r"u8.ToArray();

    public static WireResult<Range> Check(ReadOnlySpan<byte> json, string name, FieldCheck check)
    {
        if (!PwExtJson.IsValid(json))
            return WireResult<Range>.Fail($"{name} is not valid JSON");
        var range = Trim(json);
        return check(new PwExtField(json[range])) is { } error ? WireResult<Range>.Fail(error) : WireResult<Range>.Ok(range);
    }

    public static WireResult<RelayFrameCheck> Frame(ReadOnlySpan<byte> json, string path, FrameCheck check, string? checkedMember)
    {
        if (!PwExtJson.IsValid(json))
            return WireResult<RelayFrameCheck>.Fail($"{path} is not valid JSON");
        var range = Trim(json);
        var envelope = new PwExtField(json[range]);
        if (envelope.Kind != JsKind.Object)
            return WireResult<RelayFrameCheck>.Fail($"{path} must be an object");
        using var fields = envelope.Fields(rest: false);
        if (check(fields, path) is { } error)
            return WireResult<RelayFrameCheck>.Fail(error);
        var offset = range.Start.Value;
        if (checkedMember is not null && fields.Has(checkedMember))
        {
            var member = fields.MemberRange(checkedMember);
            range = (member.Start.Value + offset)..(member.End.Value + offset);
        }
        return WireResult<RelayFrameCheck>.Ok(new RelayFrameCheck(fields["requestId"].Text, fields["ok"].IsTrue, range));
    }

    public static string? Tree(JsValue frame, string path, FrameCheck check)
    {
        using var fields = new RequestFields(frame, rest: false);
        return check(fields, path);
    }

    public static string? RequestIdError(scoped PwExtField value, string path, string tooLong)
    {
        if (PwExtFormat.TextError(value, path, nonEmpty: true) is { } error)
            return error;
        return value.Stats().Length > PwExtFormat.MaxRequestIdChars ? tooLong : null;
    }

    private static Range Trim(ReadOnlySpan<byte> json) =>
        (json.Length - json.TrimStart(JsonWhiteSpace).Length)..json.TrimEnd(JsonWhiteSpace).Length;
}

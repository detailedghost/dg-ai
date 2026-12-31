using System.Text;
using System.Text.Json;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Relay;

/// <summary>A CLI request that passed its feature validator; <c>Request</c> is the browser request member as received.</summary>
public sealed record RelayCliRequest(RelayFeatureId Feature, RelayCliFacts Facts)
{
    public ReadOnlyMemory<byte> Request { get; init; }

    public bool HasStep { get; init; }

    public string? Step { get; init; }

    /// <summary>The PHI list to send in place of the request's own <c>phiSites</c>; null leaves the request as received.</summary>
    public IReadOnlyList<string>? PhiSites { get; init; }

    public string? Slug { get; init; }

    public InboxCliRequest? Inbox { get; init; }

    public string RequestId => Facts.RequestId;

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Feature = ").Append(Feature).Append(", RequestId = ").Append(RequestId);
        return true;
    }
}

public static class RelayCli
{
    public const int RequestIdMaxChars = 128;
    public const int ErrorMaxChars = 2048;
    public const string InvalidRequestId = "invalid-request";

    public static string RequestIdOf(JsValue parsed)
    {
        ArgumentNullException.ThrowIfNull(parsed);
        return parsed.TryGetProperty("requestId", out var id) && id is { Kind: JsKind.String } && id.AsString().Length <= RequestIdMaxChars
            ? id.AsString()
            : InvalidRequestId;
    }

    public static string Cut(string error)
    {
        ArgumentNullException.ThrowIfNull(error);
        return error.Length > ErrorMaxChars ? error[..ErrorMaxChars] : error;
    }

    public static WireResult<RelayCliRequest> Request(RelayFeatureId feature, JsValue parsed, ReadOnlyMemory<byte> payload)
    {
        ArgumentNullException.ThrowIfNull(parsed);
        return feature switch
        {
            RelayFeatureId.PwExt => PwExt(parsed, payload),
            RelayFeatureId.Proto => Proto(parsed),
            _ => Inbox(parsed, payload),
        };
    }

    public static WireResult<string> Cancel(JsValue parsed, ReadOnlyMemory<byte> payload)
    {
        ArgumentNullException.ThrowIfNull(parsed);
        var checkedCancel = PwExtFormat.ValidateCliCancel(payload.Span);
        return checkedCancel.IsOk ? WireResult<string>.Ok(parsed.TryGetProperty("requestId", out var id) ? id!.AsString() : "") : WireResult<string>.Fail(checkedCancel.Error!);
    }

    private static WireResult<RelayCliRequest> PwExt(JsValue parsed, ReadOnlyMemory<byte> payload)
    {
        var validated = PwExtFormat.ValidateCliRequest(payload.Span);
        if (!validated.IsOk)
            return WireResult<RelayCliRequest>.Fail(validated.Error!);
        var request = Member(parsed, "request")!;
        var step = Member(request, "step");
        var facts = new RelayCliFacts(Member(parsed, "requestId")!.AsString(), Timeout(Member(parsed, "timeoutMs")))
        {
            Verb = Member(request, "verb") is { Kind: JsKind.String } verb ? verb.AsString() : null,
            AssetId = Member(request, "assetId") is { Kind: JsKind.String } asset ? asset.AsString() : null,
        };
        return WireResult<RelayCliRequest>.Ok(
            new RelayCliRequest(RelayFeatureId.PwExt, facts)
            {
                Request = payload[validated.Value],
                HasStep = step is not null,
                Step = step is { Kind: JsKind.String } text ? text.AsString() : null,
            }
        );
    }

    private static WireResult<RelayCliRequest> Proto(JsValue parsed)
    {
        var validated = ProtoFormat.ValidateCliRequest(parsed);
        if (!validated.IsOk)
            return WireResult<RelayCliRequest>.Fail(validated.Error!);
        var cli = validated.Value;
        return WireResult<RelayCliRequest>.Ok(
            new RelayCliRequest(RelayFeatureId.Proto, new RelayCliFacts(cli.RequestId, cli.TimeoutMs) { Phase = cli.Phase, MarkedUrl = cli.MarkedUrl }) { Slug = cli.Slug }
        );
    }

    private static WireResult<RelayCliRequest> Inbox(JsValue parsed, ReadOnlyMemory<byte> payload)
    {
        var validated = InboxFormat.ValidateCliRequest(parsed);
        if (!validated.IsOk)
            return WireResult<RelayCliRequest>.Fail(validated.Error!);
        var cli = validated.Value;
        return WireResult<RelayCliRequest>.Ok(
            new RelayCliRequest(RelayFeatureId.Inbox, new RelayCliFacts(cli.RequestId, cli.TimeoutMs))
            {
                Inbox = cli,
                Request = cli.Request switch
                {
                    null => ReadOnlyMemory<byte>.Empty,
                    var request => RequestRange(payload.Span) is { } range ? payload[range] : JsJson.Stringify(request),
                },
            }
        );
    }

    private static Range? RequestRange(ReadOnlySpan<byte> frame)
    {
        try
        {
            var reader = PwExtJson.Reader(frame);
            Range? range = null;
            reader.Read();
            while (reader.Read() && reader.TokenType == JsonTokenType.PropertyName)
            {
                var named = reader.ValueTextEquals("request"u8);
                reader.Read();
                var start = (int)reader.TokenStartIndex;
                reader.Skip();
                if (named)
                    range = start..(int)reader.BytesConsumed;
            }
            return range;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static int? Timeout(JsValue? value) => value is { Kind: JsKind.Number } ? (int)value.AsNumber() : null;

    private static JsValue? Member(JsValue value, string name) => value.TryGetProperty(name, out var member) ? member : null;
}

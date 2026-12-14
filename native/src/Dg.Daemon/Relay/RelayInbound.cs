using System.Text.Json;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Relay;

/// <summary>The top-level members of a frame that the relay reads before or instead of a full parse; the last duplicate wins, as in JSON.parse.</summary>
public readonly record struct RelayRaw(bool IsJson, bool IsObject, string? Type, string? SessionId, string? RequestId, Secret? Token)
{
    public double? ProtocolVersion { get; init; }

    public static RelayRaw Scan(ReadOnlySpan<byte> json)
    {
        try
        {
            var reader = new Utf8JsonReader(json, new JsonReaderOptions { MaxDepth = 4096 });
            if (!reader.Read())
                return default;
            if (reader.TokenType != JsonTokenType.StartObject)
            {
                reader.Skip();
                return reader.Read() ? default : new RelayRaw(true, false, null, null, null, null);
            }
            string? type = null;
            string? sessionId = null;
            string? requestId = null;
            string? token = null;
            double? version = null;
            while (reader.Read() && reader.TokenType == JsonTokenType.PropertyName)
            {
                var slot = reader.ValueTextEquals("type"u8) ? 1
                    : reader.ValueTextEquals("sessionId"u8) ? 2
                    : reader.ValueTextEquals("requestId"u8) ? 3
                    : reader.ValueTextEquals("token"u8) ? 4
                    : reader.ValueTextEquals("protocolVersion"u8) ? 5
                    : 0;
                reader.Read();
                var text = slot is >= 1 and <= 4 && reader.TokenType == JsonTokenType.String ? reader.GetString() : null;
                switch (slot)
                {
                    case 1:
                        type = text;
                        break;
                    case 2:
                        sessionId = text;
                        break;
                    case 3:
                        requestId = text;
                        break;
                    case 4:
                        token = text;
                        break;
                    case 5:
                        version = reader.TokenType == JsonTokenType.Number ? reader.GetDouble() : null;
                        break;
                }
                reader.Skip();
            }
            return reader.Read() ? default : new RelayRaw(true, true, type, sessionId, requestId, token is null ? null : new Secret(token)) { ProtocolVersion = version };
        }
        catch (JsonException)
        {
            return default;
        }
        catch (InvalidOperationException)
        {
            return default;
        }
    }

    public static RelayRaw Of(JsValue? tree)
    {
        if (tree is null)
            return default;
        if (tree.Kind != JsKind.Object)
            return new RelayRaw(true, false, null, null, null, null);
        return new RelayRaw(true, true, Text(tree, "type"), Text(tree, "sessionId"), Text(tree, "requestId"), Text(tree, "token") is { } token ? new Secret(token) : null);
    }

    private static string? Text(JsValue tree, string name) =>
        tree.TryGetProperty(name, out var value) && value is { Kind: JsKind.String } ? value.AsString() : null;
}

/// <summary>An extension answer the relay hands to the waiting CLI: the checked member bytes, or the error text.</summary>
public readonly record struct RelayAnswer(RelayFeatureId Feature, string SessionId, string RequestId, bool Ok, ReadOnlyMemory<byte> Member, string? Error, bool NotReady)
{
    public static RelayAnswer FromTree(RelayFeatureId feature, ValidatedFrame frame)
    {
        ArgumentNullException.ThrowIfNull(frame);
        var requestId = frame.Member("requestId")!.AsString();
        var ok = frame.Member("ok") is { Kind: JsKind.Boolean } flag && flag.AsBoolean();
        if (ok)
            return new RelayAnswer(feature, frame.SessionId, requestId, true, Bytes(frame.Member("data")), null, false);
        if (frame.Member("notReady") is { } notReady)
            return new RelayAnswer(feature, frame.SessionId, requestId, false, JsJson.Stringify(notReady), null, true);
        return new RelayAnswer(feature, frame.SessionId, requestId, false, default, frame.Member("error")?.AsString(), false);
    }

    private static byte[] Bytes(JsValue? value) => value is null ? "null"u8.ToArray() : JsJson.Stringify(value);
}

/// <summary>Checks a successful browser result on its received bytes so the data member is never copied before the send buffer.</summary>
internal static class RelayInbound
{
    private const string Path = "chat frame";

    private static readonly string[] PwExtResultKeys = ["type", "protocolVersion", "sessionId", "token", "requestId", "ok", "data", "error"];
    private static readonly string[] PwExtDataKeys = ["text", "image", "tools"];

    public static bool IsBrowserResult(string? type) =>
        type is PwExtFormat.BrowserResultType or ProtoFormat.BrowserResultType or InboxFormat.BrowserResultType;

    public static RelayAnswer? Fast(RelayRaw raw, ReadOnlySpan<byte> payload, ReadOnlyMemory<byte> memory)
    {
        if (raw is not { IsObject: true, Type: { } type, SessionId: { } sessionId, Token: { } token, ProtocolVersion: ChatFormat.ProtocolVersion } || !IsBrowserResult(type))
            return null;
        if (!IsText(sessionId) || !IsText(token.Reveal()))
            return null;
        var check = type switch
        {
            ProtoFormat.BrowserResultType => ProtoFormat.ValidateFrame(type, payload, Path),
            InboxFormat.BrowserResultType => InboxFormat.ValidateFrame(type, payload, Path),
            _ => WireBody.Frame(payload, Path, PwExtResult, "data"),
        };
        if (!check.IsOk || !check.Value.Ok)
            return null;
        var feature = RelayRoutes.Find(type)!.Value.Feature;
        return new RelayAnswer(feature, sessionId, check.Value.RequestId, true, memory[check.Value.Range], null, false);
    }

    private static bool IsText(string text) => JsText.IsWellFormed(text) && !JsText.IsBlank(text);

    private static string? PwExtResult(scoped RequestFields frame, string path)
    {
        if (frame.FirstUnknown(PwExtResultKeys) is not null || frame.Has("error"))
            return path;
        if (WireBody.RequestIdError(frame["requestId"], path, path) is not null)
            return path;
        var ok = frame["ok"];
        if (!ok.IsBoolean || !ok.IsTrue)
            return path;
        var data = frame["data"];
        if (data.Kind != JsKind.Object)
            return path;
        using var fields = data.Fields(rest: false);
        if (fields.FirstUnknown(PwExtDataKeys) is not null)
            return path;
        var text = fields["text"];
        if (PwExtFormat.TextError(text, path) is not null || text.Stats().Length > PwExtFormat.MaxTextChars)
            return path;
        if (fields.Has("image") && !IsImage(fields["image"], path))
            return path;
        return fields.Has("tools") && PwExtFormat.ToolsError(fields["tools"], path) is not null ? path : null;
    }

    private static bool IsImage(scoped PwExtField image, string path) =>
        PwExtFormat.TextError(image, path) is null
        && image.Stats().Length <= PwExtFormat.MaxImageChars
        && (image.IsRaw ? IsEscapedImageDataUrl(new JsonStringUnits(image.RawStringBody)) : PwExtScan.IsImageDataUrl(image.Text));

    private static bool IsEscapedImageDataUrl(JsonStringUnits units)
    {
        if (!Expect(ref units, "data:image/") || !units.MoveNext(out var kind))
            return false;
        if (!(kind switch { 'j' => Expect(ref units, "peg;base64,"), 'p' => Expect(ref units, "ng;base64,"), _ => false }))
            return false;
        var digits = 0;
        var padded = false;
        while (units.MoveNext(out var unit))
        {
            if (unit == '=')
                padded = true;
            else if (!padded && (char.IsAsciiLetterOrDigit(unit) || unit is '+' or '/'))
                digits++;
            else
                return false;
        }
        return digits > 0;
    }

    private static bool Expect(ref JsonStringUnits units, string text)
    {
        foreach (var expected in text)
        {
            if (!units.MoveNext(out var unit) || unit != expected)
                return false;
        }
        return true;
    }
}

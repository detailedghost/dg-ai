using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public static partial class PwExtFormat
{
    private const string CliRequestPath = "pw-ext CLI request";
    private const string CliCancelPath = "pw-ext CLI cancel";
    private const string ResponsePath = "pw-ext response";

    private static readonly string[] CliRequestKeys = ["type", "requestId", "request", "timeoutMs", "protocolVersion"];
    private static readonly string[] CliCancelKeys = ["type", "requestId", "protocolVersion"];
    private static readonly string[] BrowserRequestKeys = ["type", "protocolVersion", "sessionId", "requestId", "request", "timeoutMs"];
    private static readonly string[] BrowserCancelKeys = ["type", "protocolVersion", "sessionId", "requestId"];
    private static readonly string[] BrowserResultKeys = ["type", "protocolVersion", "sessionId", "token", "requestId", "ok", "data", "error"];
    private static readonly string[] ResponseKeys = ["text", "image", "tools"];
    private static readonly string[] ToolKeys = ["name", "title", "description", "inputSchema", "annotations"];
    private static readonly string[] OptionalToolTexts = ["title", "inputSchema", "annotations"];

    /// <summary>Checks a <c>cli-pw-ext-request</c> frame; the value is the byte range of its <c>request</c> member.</summary>
    public static WireResult<Range> ValidateCliRequest(ReadOnlySpan<byte> frame)
    {
        if (!PwExtJson.IsValid(frame))
            return WireResult<Range>.Fail($"{CliRequestPath} is not valid JSON");
        var tables = PwExtVerbs.Load();
        if (!tables.IsOk)
            return WireResult<Range>.Fail(tables.Error!);
        var trimmed = frame.Trim(JsonWhiteSpace);
        var offset = frame.Length - frame.TrimStart(JsonWhiteSpace).Length;
        var envelope = new PwExtField(trimmed);
        if (envelope.Kind != JsKind.Object)
            return WireResult<Range>.Fail($"{CliRequestPath} must be an object");
        using var fields = envelope.Fields(rest: false);
        if (CliRequestError(fields, tables.Value) is { } error)
            return WireResult<Range>.Fail(error);
        var range = fields.MemberRange("request");
        return WireResult<Range>.Ok((range.Start.Value + offset)..(range.End.Value + offset));
    }

    public static WireResult<Range> ValidateCliCancel(ReadOnlySpan<byte> frame)
    {
        if (!JsJson.TryParse(frame, out var value))
            return WireResult<Range>.Fail($"{CliCancelPath} is not valid JSON");
        return CliCancelError(value) is { } error ? WireResult<Range>.Fail(error) : WireResult<Range>.Ok(Range.All);
    }

    private static string? CliRequestError(scoped RequestFields frame, PwExtVerbTables tables)
    {
        if (!frame["type"].Is(CliRequestType))
            return $"{CliRequestPath}.type must be \"{CliRequestType}\"";
        if (frame.FirstUnknown(CliRequestKeys) is { } unknown)
            return $"{CliRequestPath} has unknown field \"{unknown}\"";
        return RequestIdError(frame["requestId"].Value, $"{CliRequestPath}.requestId")
            ?? RequestError(frame["request"], tables)
            ?? (frame.Has("timeoutMs") ? TimeoutError(frame["timeoutMs"].Value, $"{CliRequestPath}.timeoutMs") : null);
    }

    internal static string? CliCancelError(JsValue? value)
    {
        if (WireCheck.Record(value, CliCancelPath) is { } recordError)
            return recordError;
        using var frame = new RequestFields(value!, rest: false);
        if (!frame["type"].Is(CliCancelType))
            return $"{CliCancelPath}.type must be \"{CliCancelType}\"";
        if (frame.FirstUnknown(CliCancelKeys) is { } unknown)
            return $"{CliCancelPath} has unknown field \"{unknown}\"";
        return RequestIdError(frame["requestId"].Value, $"{CliCancelPath}.requestId");
    }

    internal static string? BrowserRequestError(JsValue frame, string path)
    {
        var tables = PwExtVerbs.Load();
        if (!tables.IsOk)
            return tables.Error;
        using var value = new RequestFields(frame, rest: false);
        return RequestIdError(value["requestId"].Value, $"{path}.requestId")
            ?? RequestError(value["request"], tables.Value)
            ?? TimeoutError(value["timeoutMs"].Value, $"{path}.timeoutMs")
            ?? OnlyKeys(value, path, BrowserRequestKeys);
    }

    internal static string? BrowserCancelError(JsValue frame, string path)
    {
        using var value = new RequestFields(frame, rest: false);
        return RequestIdError(value["requestId"].Value, $"{path}.requestId") ?? OnlyKeys(value, path, BrowserCancelKeys);
    }

    internal static string? BrowserResultError(JsValue frame, string path)
    {
        using var value = new RequestFields(frame, rest: false);
        if (RequestIdError(value["requestId"].Value, $"{path}.requestId") is { } idError)
            return idError;
        var ok = value["ok"].Value;
        if (ok is not { Kind: JsKind.Boolean })
            return $"{path}.ok must be a boolean";
        if (ok.AsBoolean())
        {
            if (value.Has("error"))
                return $"successful {path} must not contain an error";
            if (ResponseError(value["data"].Value) is { } dataError)
                return dataError;
        }
        else
        {
            if (value.Has("data"))
                return $"failed {path} must not contain data";
            var error = value["error"].Value;
            if (WireCheck.Text(error, $"{path}.error", nonEmpty: true) is { } errorError)
                return errorError;
            if (error!.AsString().Length > MaxErrorChars)
                return $"{path}.error exceeds {MaxErrorChars} characters";
        }
        return OnlyKeys(value, path, BrowserResultKeys);
    }

    internal static string? ResponseError(JsValue? value)
    {
        if (WireCheck.Record(value, ResponsePath) is { } recordError)
            return recordError;
        using var response = new RequestFields(value!, rest: false);
        if (OnlyKeys(response, ResponsePath, ResponseKeys) is { } unknown)
            return unknown;
        var text = response["text"].Value;
        if (WireCheck.Text(text, $"{ResponsePath}.text") is { } textError)
            return textError;
        if (text!.AsString().Length > MaxTextChars)
            return $"{ResponsePath}.text exceeds {MaxTextChars} characters";
        var image = response["image"].Value;
        if (image is not null)
        {
            if (WireCheck.Text(image, $"{ResponsePath}.image") is { } imageError)
                return imageError;
            if (image.AsString().Length > MaxImageChars)
                return $"{ResponsePath}.image exceeds {MaxImageChars} characters";
            if (!PwExtScan.IsImageDataUrl(image.AsString()))
                return $"{ResponsePath}.image must be a base64 JPEG or PNG data URL";
        }
        return response.Has("tools") ? ToolsError(response["tools"], $"{ResponsePath}.tools") : null;
    }

    internal static string? ToolsError(scoped PwExtField tools, string path)
    {
        if (tools.Kind != JsKind.Array)
            return $"{path} must be an array";
        if (tools.ItemCount(MaxTools) > MaxTools)
            return $"{path} exceeds {MaxTools} entries";
        var index = 0;
        foreach (var tool in tools.EnumerateItems())
        {
            if (ToolError(tool, $"{path}[{index++}]") is { } error)
                return error;
        }
        return null;
    }

    private static string? ToolError(scoped PwExtField tool, string entry)
    {
        if (tool.Kind != JsKind.Object)
            return $"{entry} must be an object";
        using var fields = tool.Fields(rest: false);
        if (OnlyKeys(fields, entry, ToolKeys) is { } unknown)
            return unknown;
        var name = fields["name"];
        if (TextError(name, $"{entry}.name", nonEmpty: true) is { } nameError)
            return nameError;
        if (name.Stats().Length > MaxToolNameChars)
            return $"{entry}.name exceeds {MaxToolNameChars} characters";
        if (TextError(fields["description"], $"{entry}.description") is { } descriptionError)
            return descriptionError;
        foreach (var key in OptionalToolTexts)
        {
            if (fields.Has(key) && TextError(fields[key], $"{entry}.{key}") is { } keyError)
                return keyError;
        }
        return null;
    }

    private static string? RequestIdError(JsValue? value, string path)
    {
        if (WireCheck.Text(value, path, nonEmpty: true) is { } error)
            return error;
        return value!.AsString().Length > MaxRequestIdChars ? $"{path} exceeds {MaxRequestIdChars} characters" : null;
    }

    private static string? TimeoutError(JsValue? value, string path) =>
        PwExtScan.IsSafeInteger(value) && value!.AsNumber() is >= 1 and <= MaxTimeoutMs
            ? null
            : $"{path} must be an integer between 1 and {MaxTimeoutMs}";

    private static string? OnlyKeys(scoped RequestFields value, string path, IReadOnlyList<string> allowed) =>
        value.FirstUnknown(allowed) is { } unknown ? $"{path} has unknown field \"{unknown}\"" : null;
}

using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public static partial class InboxFormat
{
    private const string ResponsePath = "inbox browser response";
    private const double MaxSafeInteger = 9_007_199_254_740_991;

    private static readonly string[] ResponseKeys = ["folders", "filters", "messages", "folder", "filter", "hasMore"];
    private static readonly string[] FolderKeys = ["id", "name", "type", "path", "parentId", "total", "unread", "aliases"];
    private static readonly string[] FolderKinds = ["folder", "label", "system"];
    private static readonly string[] FolderTexts = ["path", "parentId"];
    private static readonly string[] FilterKeys = ["id", "name", "enabled", "conditions", "actions", "sequence"];
    private static readonly string[] MessageKeys =
    [
        "id",
        "from",
        "fromDomain",
        "senderName",
        "subject",
        "snippet",
        "folderId",
        "folderName",
        "read",
        "isRead",
        "receivedAt",
        "categories",
        "labels",
        "threadId",
    ];
    private static readonly string[] MessageTexts = ["fromDomain", "senderName", "folderName", "receivedAt", "threadId"];
    private static readonly string[] ResultKeys = ["type", "protocolVersion", "sessionId", "token", "requestId", "ok", "data", "error"];

    public static WireResult<Range> ValidateBrowserResponse(ReadOnlySpan<byte> response) => WireBody.Check(response, ResponsePath, ResponseError);

    public static WireResult<RelayFrameCheck> ValidateFrame(string type, ReadOnlySpan<byte> frame, string path)
    {
        ArgumentNullException.ThrowIfNull(type);
        ArgumentNullException.ThrowIfNull(path);
        return type switch
        {
            BrowserRequestType => WireBody.Frame(frame, path, BrowserRequestFrameError, "request"),
            BrowserResultType => WireBody.Frame(frame, path, BrowserResultError, "data"),
            _ => WireResult<RelayFrameCheck>.Fail($"{type} is not an inbox relay frame"),
        };
    }

    internal static string? FrameError(string type, JsValue frame, string path) =>
        WireBody.Tree(frame, path, type == BrowserRequestType ? BrowserRequestFrameError : BrowserResultError);

    private static string? BrowserRequestFrameError(scoped RequestFields frame, string path) =>
        WireBody.RequestIdError(frame["requestId"], $"{path}.requestId", "inbox requestId exceeds 128 characters")
        ?? BrowserRequestError(frame["request"]);

    private static string? BrowserResultError(scoped RequestFields frame, string path)
    {
        if (WireBody.RequestIdError(frame["requestId"], $"{path}.requestId", "inbox requestId exceeds 128 characters") is { } idError)
            return idError;
        var ok = frame["ok"];
        if (!ok.IsBoolean)
            return "inbox result.ok must be a boolean";
        if (ok.IsTrue)
        {
            if (frame.Has("error"))
                return "successful inbox result must not contain an error";
            if (ResponseError(frame["data"]) is { } dataError)
                return dataError;
        }
        else
        {
            if (frame.Has("data"))
                return "failed inbox result must not contain data";
            var error = frame["error"];
            if (PwExtFormat.TextError(error, "inbox result.error", nonEmpty: true) is { } errorError)
                return errorError;
            if (error.Stats().Length > MaxErrorChars)
                return $"inbox result.error exceeds {MaxErrorChars} characters";
        }
        return frame.FirstUnknown(ResultKeys) is null ? null : "unknown inbox result field";
    }

    private static string? ResponseError(scoped PwExtField value)
    {
        if (value.Kind != JsKind.Object)
            return $"{ResponsePath} must be an object";
        using var response = value.Fields(rest: false);
        var error =
            Unknown(response, ResponsePath, ResponseKeys)
            ?? ListError(response["folders"], "folders", 2000)
            ?? ListError(response["filters"], "filters", 1000)
            ?? ListError(response["messages"], "messages", MaxPageSize)
            ?? (response.Has("folder") ? FolderError(response["folder"]) : null)
            ?? (response.Has("filter") ? FilterError(response["filter"]) : null)
            ?? (response.Has("hasMore") && !response["hasMore"].IsBoolean ? $"{ResponsePath}.hasMore must be a boolean" : null);
        if (error is not null)
            return error;
        return value.StringifiedBytes() > MaxResponseBytes ? $"{ResponsePath} exceeds {MaxResponseBytes} bytes" : null;
    }

    private static string? ListError(scoped PwExtField list, string key, int max)
    {
        if (!list.Exists)
            return null;
        if (list.Kind != JsKind.Array || list.ItemCount(max) > max)
            return $"{ResponsePath}.{key} must be an array of at most {max} items";
        foreach (var item in list.EnumerateItems())
        {
            var error = key switch
            {
                "folders" => FolderError(item),
                "filters" => FilterError(item),
                _ => MessageError(item),
            };
            if (error is not null)
                return error;
        }
        return null;
    }

    private static string? FolderError(scoped PwExtField value)
    {
        const string path = "inbox folder";
        if (value.Kind != JsKind.Object)
            return $"{path} must be an object";
        using var folder = value.Fields(rest: false);
        return Unknown(folder, path, FolderKeys)
            ?? Text(folder["id"], $"{path}.id")
            ?? Text(folder["name"], $"{path}.name")
            ?? OptionalTexts(folder, FolderTexts, path, 1024)
            ?? (folder.Has("type") ? Choice(folder["type"], $"{path}.type", FolderKinds) : null)
            ?? (folder.Has("total") ? Integer(folder["total"], $"{path}.total", 0, MaxSafeInteger) : null)
            ?? (folder.Has("unread") ? Integer(folder["unread"], $"{path}.unread", 0, MaxSafeInteger) : null)
            ?? (folder.Has("aliases") ? Strings(folder["aliases"], $"{path}.aliases", 64) : null);
    }

    private static string? FilterError(scoped PwExtField value)
    {
        const string path = "inbox filter";
        if (value.Kind != JsKind.Object)
            return $"{path} must be an object";
        using var filter = value.Fields(rest: false);
        return Unknown(filter, path, FilterKeys)
            ?? Text(filter["id"], $"{path}.id")
            ?? Text(filter["name"], $"{path}.name")
            ?? (filter["enabled"].IsBoolean ? null : $"{path}.enabled must be a boolean")
            ?? Strings(filter["conditions"], $"{path}.conditions", 200, 65_536)
            ?? Strings(filter["actions"], $"{path}.actions", 200, 65_536)
            ?? (filter.Has("sequence") ? Integer(filter["sequence"], $"{path}.sequence", 0, MaxSafeInteger) : null);
    }

    private static string? MessageError(scoped PwExtField value)
    {
        const string path = "inbox message";
        if (value.Kind != JsKind.Object)
            return $"{path} must be an object";
        using var message = value.Fields(rest: false);
        if (Unknown(message, path, MessageKeys) is { } unknown)
            return unknown;
        if (!IsText(message["id"], 1024, empty: false))
            return Text(message["id"], $"{path}.id");
        if (!IsText(message["folderId"], 1024, empty: false))
            return Text(message["folderId"], $"{path}.folderId");
        if (!IsText(message["from"], 2048, empty: true))
            return Text(message["from"], $"{path}.from", 2048, empty: true);
        if (!IsText(message["subject"], 2048, empty: true))
            return Text(message["subject"], $"{path}.subject", 2048, empty: true);
        if (!IsText(message["snippet"], 4096, empty: true))
            return Text(message["snippet"], $"{path}.snippet", 4096, empty: true);
        foreach (var key in MessageTexts)
        {
            if (message.Has(key) && !IsText(message[key], 1024, empty: false))
                return Text(message[key], $"{path}.{key}");
        }
        if (message.Has("read") && !message["read"].IsBoolean)
            return $"{path}.read must be a boolean";
        if (message.Has("isRead") && !message["isRead"].IsBoolean)
            return $"{path}.isRead must be a boolean";
        return (message.Has("categories") ? Strings(message["categories"], $"{path}.categories", 100) : null)
            ?? (message.Has("labels") ? Strings(message["labels"], $"{path}.labels", 100) : null);
    }
}

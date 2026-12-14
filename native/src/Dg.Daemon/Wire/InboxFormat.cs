using Dg.Core.Credentials;
using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public sealed record InboxCliRequest(
    string RequestId,
    string Operation,
    string? Name,
    string? Provider,
    JsValue? Profile,
    Secret? Cache,
    JsValue? Request,
    int? TimeoutMs
);

public static partial class InboxFormat
{
    public const int MaxPageSize = 200;
    public const int MaxMessageIds = 200;
    public const int MaxCacheBytes = 524_288;
    public const int MaxTimeoutMs = 120_000;
    public const int DefaultTimeoutMs = 30_000;
    public const int MaxResponseBytes = 786_432;
    public const int MaxErrorChars = 2048;

    public const string CliRequestType = "cli-inbox-request";
    public const string CliResultType = "cli-inbox-result";
    public const string BrowserRequestType = "inbox-browser-request";
    public const string BrowserResultType = "inbox-browser-result";

    private const string CliPath = "inbox CLI request";
    private const string RequestPath = "inbox browser request";
    private const string ProfilePath = "inbox profile";
    private const int MaxTabId = 2_147_483_647;

    private static readonly string[] Providers = ["protonmail", "gmail", "outlook"];
    private static readonly string[] CliTypes = [CliRequestType];
    private static readonly string[] CliOperations = ["profile-get", "profile-set", "profile-list", "cache-get", "cache-set", "browser"];
    private static readonly string[] ProfileKeys = ["provider", "accountHint", "tabId", "gmail", "outlook"];
    private static readonly string[] GmailKeys = ["clientId", "clientSecretEnv", "accessTokenEnv", "refreshTokenEnv", "authMode", "redirectUri", "scopes", "pageSize"];
    private static readonly string[] OutlookKeys = [.. GmailKeys, "tenantId", "authority", "loginHint"];
    private static readonly string[] SettingsTexts = ["clientId", "redirectUri", "tenantId", "authority", "loginHint"];
    private static readonly string[] EnvKeys = ["clientSecretEnv", "accessTokenEnv", "refreshTokenEnv"];
    private static readonly string[] GmailAuthModes = ["browser", "device-code", "env"];
    private static readonly string[] OutlookAuthModes = ["browser", "device-code", "silent", "env"];
    private static readonly string[] FolderTypes = ["folder", "label"];
    private static readonly string[] RequestTexts = ["accountHint", "folderId", "targetFolderId", "labelId", "id", "name", "parentId"];

    private static readonly Dictionary<string, string[]> Operations = new(StringComparer.Ordinal)
    {
        ["session-status"] = [],
        ["list-folders"] = [],
        ["list-filters"] = [],
        ["list-messages"] = ["page", "pageSize", "folderId"],
        ["create-folder"] = ["name", "type", "parentId"],
        ["rename-folder"] = ["id", "name", "parentId", "moveToRoot"],
        ["delete-folder"] = ["id"],
        ["create-filter"] = ["name", "sieve", "enabled"],
        ["update-filter"] = ["id", "name", "sieve", "enabled"],
        ["delete-filter"] = ["id"],
        ["reorder-filters"] = ["ids"],
        ["move-messages"] = ["messageIds", "targetFolderId"],
        ["mark-read"] = ["messageIds"],
        ["unlabel-messages"] = ["messageIds", "labelId"],
    };

    private static readonly string[] OperationNames = [.. Operations.Keys];

    private static readonly Dictionary<string, string[]> RequestKeys = AllowedKeys(Operations, ["operation", "tabId", "accountHint"]);

    private static readonly Dictionary<string, string[]> CliKeys = AllowedKeys(
        new(StringComparer.Ordinal)
        {
            ["profile-get"] = ["name"],
            ["profile-set"] = ["name", "profile"],
            ["profile-list"] = [],
            ["cache-get"] = ["name", "provider"],
            ["cache-set"] = ["name", "provider", "cache"],
            ["browser"] = ["request"],
        },
        ["type", "requestId", "operation", "timeoutMs", "protocolVersion"]
    );

    public static WireResult<string> ValidateProvider(JsValue? value) =>
        Choice(new PwExtField(value), "inbox provider", Providers) is { } error
            ? WireResult<string>.Fail(error)
            : WireResult<string>.Ok(value!.AsString());

    public static WireResult<string> ValidateProfileName(JsValue? value) =>
        ProfileNameError(new PwExtField(value)) is { } error ? WireResult<string>.Fail(error) : WireResult<string>.Ok(value!.AsString());

    public static WireResult<Secret> ValidateAuthCache(JsValue? value) =>
        AuthCacheError(new PwExtField(value)) is { } error
            ? WireResult<Secret>.Fail(error)
            : WireResult<Secret>.Ok(new Secret(value!.AsString()));

    public static WireResult<JsValue> ValidateProfile(JsValue? value) =>
        ProfileError(new PwExtField(value)) is { } error ? WireResult<JsValue>.Fail(error) : WireResult<JsValue>.Ok(value!);

    public static WireResult<JsValue> ValidateBrowserRequest(JsValue? value) =>
        BrowserRequestError(new PwExtField(value)) is { } error ? WireResult<JsValue>.Fail(error) : WireResult<JsValue>.Ok(value!);

    public static WireResult<InboxCliRequest> ValidateCliRequest(JsValue? value)
    {
        if (CliRequestError(new PwExtField(value)) is { } error)
            return WireResult<InboxCliRequest>.Fail(error);
        var cache = WireCheck.Get(value!, "cache");
        var timeout = WireCheck.Get(value!, "timeoutMs");
        var operation = WireCheck.Get(value!, "operation")!.AsString();
        return WireResult<InboxCliRequest>.Ok(
            new InboxCliRequest(
                WireCheck.Get(value!, "requestId")!.AsString(),
                operation,
                operation == "browser" || operation == "profile-list" ? null : WireCheck.Get(value!, "name")!.AsString(),
                operation.StartsWith("cache-", StringComparison.Ordinal) ? WireCheck.Get(value!, "provider")!.AsString() : null,
                operation == "profile-set" ? WireCheck.Get(value!, "profile") : null,
                operation == "cache-set" ? new Secret(cache!.AsString()) : null,
                operation == "browser" ? WireCheck.Get(value!, "request") : null,
                timeout is null ? null : (int)timeout.AsNumber()
            )
        );
    }

    private static string? CliRequestError(scoped PwExtField value)
    {
        if (value.Kind != JsKind.Object)
            return $"{CliPath} must be an object";
        using var cli = value.Fields(rest: false);
        if (Choice(cli["type"], $"{CliPath}.type", CliTypes) is { } typeError)
            return typeError;
        if (Choice(cli["operation"], $"{CliPath}.operation", CliOperations) is { } operationError)
            return operationError;
        var operation = cli["operation"].Text;
        if (Unknown(cli, CliPath, CliKeys[operation]) is { } unknown)
            return unknown;
        var error =
            Text(cli["requestId"], $"{CliPath}.requestId", 128)
            ?? (cli.Has("protocolVersion") ? Integer(cli["protocolVersion"], $"{CliPath}.protocolVersion", 1, 1) : null)
            ?? (cli.Has("timeoutMs") ? Integer(cli["timeoutMs"], $"{CliPath}.timeoutMs", 1, MaxTimeoutMs) : null);
        if (error is not null)
            return error;
        if (operation == "browser")
            error = BrowserRequestError(cli["request"]);
        else if (operation != "profile-list")
            error = ProfileNameError(cli["name"]);
        if (error is null && operation == "profile-set")
            error = ProfileError(cli["profile"]);
        if (error is null && operation.StartsWith("cache-", StringComparison.Ordinal))
            error = Choice(cli["provider"], "inbox provider", Providers);
        if (error is null && operation == "cache-set")
            error = AuthCacheError(cli["cache"]);
        return error;
    }

    private static string? ProfileNameError(scoped PwExtField value)
    {
        const string path = "inbox profile name";
        if (Text(value, path, 128) is { } error)
            return error;
        return IsProfileName(value.Text) ? null : $"{path} must use letters, numbers, dots, underscores or hyphens";
    }

    private static string? AuthCacheError(scoped PwExtField value) => Text(value, "inbox OAuth cache", MaxCacheBytes, empty: true);

    private static string? ProfileError(scoped PwExtField value)
    {
        if (value.Kind != JsKind.Object)
            return $"{ProfilePath} must be an object";
        using var profile = value.Fields(rest: false);
        return Unknown(profile, ProfilePath, ProfileKeys)
            ?? Choice(profile["provider"], "inbox provider", Providers)
            ?? (profile.Has("accountHint") ? Text(profile["accountHint"], $"{ProfilePath}.accountHint", 320) : null)
            ?? (profile.Has("tabId") ? Integer(profile["tabId"], $"{ProfilePath}.tabId", 0, MaxTabId) : null)
            ?? (profile.Has("gmail") ? SettingsError(profile["gmail"], "gmail") : null)
            ?? (profile.Has("outlook") ? SettingsError(profile["outlook"], "outlook") : null);
    }

    private static string? SettingsError(scoped PwExtField value, string provider)
    {
        var gmail = provider == "gmail";
        var path = $"{ProfilePath}.{provider}";
        if (value.Kind != JsKind.Object)
            return $"{path} must be an object";
        using var settings = value.Fields(rest: false);
        if (Unknown(settings, path, gmail ? GmailKeys : OutlookKeys) is { } unknown)
            return unknown;
        if (OptionalTexts(settings, SettingsTexts, path, 2048) is { } textError)
            return textError;
        foreach (var key in EnvKeys)
        {
            if (!settings.Has(key))
                continue;
            if (Text(settings[key], $"{path}.{key}", 128) is { } envError)
                return envError;
            if (!IsEnvName(settings[key].Text))
                return $"{path}.{key} must name an environment variable";
        }
        return (settings.Has("authMode") ? Choice(settings["authMode"], $"{path}.authMode", gmail ? GmailAuthModes : OutlookAuthModes) : null)
            ?? (settings.Has("pageSize") ? Integer(settings["pageSize"], $"{path}.pageSize", 1, gmail ? 500 : 200) : null)
            ?? (settings.Has("scopes") ? Strings(settings["scopes"], $"{path}.scopes", 32, 2048) : null);
    }

    private static string? BrowserRequestError(scoped PwExtField value)
    {
        if (value.Kind != JsKind.Object)
            return $"{RequestPath} must be an object";
        using var request = value.Fields(rest: false);
        if (Choice(request["operation"], $"{RequestPath}.operation", OperationNames) is { } operationError)
            return operationError;
        var operation = request["operation"].Text;
        var error =
            Unknown(request, RequestPath, RequestKeys[operation])
            ?? OptionalTexts(request, RequestTexts, RequestPath, 1024)
            ?? (request.Has("tabId") ? Integer(request["tabId"], $"{RequestPath}.tabId", 0, MaxTabId) : null)
            ?? (request.Has("page") ? Integer(request["page"], $"{RequestPath}.page", 0, 1_000_000) : null)
            ?? (request.Has("pageSize") ? Integer(request["pageSize"], $"{RequestPath}.pageSize", 1, MaxPageSize) : null)
            ?? (request.Has("sieve") ? Text(request["sieve"], $"{RequestPath}.sieve", 65_536, empty: true) : null)
            ?? (request.Has("enabled") && !request["enabled"].IsBoolean ? $"{RequestPath}.enabled must be a boolean" : null)
            ?? (request.Has("moveToRoot") && !request["moveToRoot"].IsBoolean ? $"{RequestPath}.moveToRoot must be a boolean" : null)
            ?? (request["moveToRoot"].IsTrue && request.Has("parentId") ? $"{RequestPath}.moveToRoot conflicts with parentId" : null)
            ?? (request.Has("type") ? Choice(request["type"], $"{RequestPath}.type", FolderTypes) : null);
        if (error is not null)
            return error;
        return operation switch
        {
            "move-messages" => MessageIdsError(request) ?? Text(request["targetFolderId"], $"{RequestPath}.targetFolderId"),
            "mark-read" => MessageIdsError(request),
            "unlabel-messages" => MessageIdsError(request) ?? Text(request["labelId"], $"{RequestPath}.labelId"),
            "update-filter" or "delete-filter" or "delete-folder" => Text(request["id"], $"{RequestPath}.id"),
            "rename-folder" => Text(request["id"], $"{RequestPath}.id") ?? Text(request["name"], $"{RequestPath}.name"),
            "create-folder" or "create-filter" => Text(request["name"], $"{RequestPath}.name"),
            "reorder-filters" => Strings(request["ids"], $"{RequestPath}.ids", 1000, 1024, 1),
            _ => null,
        };
    }

    private static string? MessageIdsError(scoped RequestFields request) =>
        Strings(request["messageIds"], $"{RequestPath}.messageIds", MaxMessageIds, 1024, 1);

    private static string? OptionalTexts(scoped RequestFields record, string[] keys, string path, int max)
    {
        foreach (var key in keys)
        {
            if (record.Has(key) && Text(record[key], $"{path}.{key}", max) is { } error)
                return error;
        }
        return null;
    }

    private static string? Unknown(scoped RequestFields record, string path, string[] allowed) =>
        record.FirstUnknown(allowed) is { } unknown ? $"{path}.{unknown} is not supported" : null;

    private static bool IsText(scoped PwExtField value, int max, bool empty)
    {
        if (!value.IsString)
            return false;
        var stats = value.Stats();
        return (empty || !stats.Blank) && stats.Utf8Bytes <= max;
    }

    private static string? Text(scoped PwExtField value, string path, int max = 1024, bool empty = false) =>
        IsText(value, max, empty) ? null : $"{path} must be {(empty ? "a" : "a non-empty")} string of at most {max} bytes";

    private static bool IsInteger(scoped PwExtField value, double min, double max) =>
        value.IsSafeInteger && value.Number >= min && value.Number <= max;

    private static string? Integer(scoped PwExtField value, string path, double min, double max) =>
        IsInteger(value, min, max) ? null : $"{path} must be an integer between {JsText.NumberText(min)} and {JsText.NumberText(max)}";

    private static string? Choice(scoped PwExtField value, string path, string[] allowed)
    {
        foreach (var item in allowed)
        {
            if (value.Is(item))
                return null;
        }
        return $"{path} must be one of {string.Join(", ", allowed)}";
    }

    private static string? Strings(scoped PwExtField value, string path, int max, int maxBytes = 1024, int min = 0)
    {
        if (value.Kind != JsKind.Array)
            return StringsCountError(path, min, max);
        var count = value.ItemCount(max);
        if (count < min || count > max)
            return StringsCountError(path, min, max);
        var index = 0;
        foreach (var item in value.EnumerateItems())
        {
            if (!IsText(item, maxBytes, empty: false))
                return Text(item, $"{path}[{index}]", maxBytes);
            index++;
        }
        return null;
    }

    private static string StringsCountError(string path, int min, int max) => $"{path} must be an array of {min} to {max} strings";

    private static bool IsProfileName(string text)
    {
        if (text.Length == 0 || !char.IsAsciiLetterOrDigit(text[0]))
            return false;
        foreach (var c in text.AsSpan(1))
        {
            if (!char.IsAsciiLetterOrDigit(c) && c is not ('_' or '.' or '-'))
                return false;
        }
        return true;
    }

    private static bool IsEnvName(string text)
    {
        if (text.Length == 0 || !(char.IsAsciiLetter(text[0]) || text[0] == '_'))
            return false;
        foreach (var c in text.AsSpan(1))
        {
            if (!char.IsAsciiLetterOrDigit(c) && c != '_')
                return false;
        }
        return true;
    }

    private static Dictionary<string, string[]> AllowedKeys(Dictionary<string, string[]> extra, string[] common)
    {
        var keys = new Dictionary<string, string[]>(StringComparer.Ordinal);
        foreach (var (name, fields) in extra)
            keys[name] = [.. common, .. fields];
        return keys;
    }
}

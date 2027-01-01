using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public static partial class PwExtFormat
{
    public const int DefaultTimeoutMs = 120_000;
    public const int MaxTimeoutMs = 300_000;
    public const int MaxTextChars = 100_000;
    public const int ProtoPreviewMaxChars = 600_000;
    public const int MaxImageChars = ProtoPreviewMaxChars;
    public const int MaxUrlChars = 2048;
    public const int MaxUploadBytes = 26_214_400;
    public const int MaxCallArgsBytes = 16_384;
    public const int MaxToolNameChars = 128;
    public const int UnmaskMaxMinutes = 60;
    public const int UnmaskDefaultMinutes = 15;
    public const int MinSecretChars = 4;
    public const int FetchMaxBodyBytes = 16_384;
    public const int FetchMaxHeaders = 20;
    public const int MaxPathChars = 256;
    public const int MaxTools = 100;
    public const int MaxRequestIdChars = 128;
    public const int MaxErrorChars = 2048;

    public const string CliRequestType = "cli-pw-ext-request";
    public const string CliCancelType = "cli-pw-ext-cancel";
    public const string BrowserRequestType = "pw-ext-browser-request";
    public const string BrowserResultType = "pw-ext-browser-result";
    public const string BrowserCancelType = "pw-ext-browser-cancel";

    public static IReadOnlyList<int> MinExtensionVersion { get; } = [8, 0, 0];

    public static IReadOnlyList<int> StepExtensionVersion { get; } = [9, 12, 0];

    private const string RequestPath = "pw-ext request";

    private static readonly byte[] JsonWhiteSpace = " \t\n\r"u8.ToArray();

    private static readonly Dictionary<string, string[]> Fields = new(StringComparer.Ordinal)
    {
        ["current"] = ["tabId"],
        ["snapshot"] = ["tabId"],
        ["screenshot"] = ["tabId"],
        ["selection"] = ["tabId"],
        ["console"] = ["tabId"],
        ["tabs"] = ["tabId"],
        ["open"] = ["tabId", "url"],
        ["new"] = ["tabId", "url"],
        ["select"] = ["tabId"],
        ["close"] = ["tabId", "group"],
        ["click"] = ["tabId", "target", "trusted", "at"],
        ["count"] = ["tabId", "target"],
        ["fill"] = ["tabId", "target", "value", "secret", "credential"],
        ["press"] = ["tabId", "key", "trusted"],
        ["unmask"] = ["tabId", "minutes", "off"],
        ["trusted"] = ["tabId", "off"],
        ["pick"] = ["tabId", "target", "value", "trusted"],
        ["upload"] = ["tabId", "target", "assetId", "fileName", "fileSize", "fileType", "filePath"],
        ["tools"] = ["tabId"],
        ["call"] = ["tabId", "tool", "args"],
        ["webmcp-tools"] = [],
        ["webmcp-call"] = ["tool", "args"],
        ["dialog"] = ["tabId", "answer", "text"],
        ["network"] = ["tabId", "filter", "limit", "since", "values"],
        ["storage"] = ["tabId", "area", "key", "keysOnly", "values"],
        ["fetch"] = ["tabId", "url", "method", "body", "contentType", "headers", "auth", "values"],
        ["credential"] = ["tabId", "name", "source", "key", "path"],
        ["dg-site"] = ["url", "session", "id", "instance", "mode", "site"],
    };

    public static bool IsSecretTooShort(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        return PwExtScan.CollapseWhiteSpace(value).Length < MinSecretChars;
    }

    public static bool IsWebUrl(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        return Core.Url.WhatwgUrl.TryParse(value, out _);
    }

    public static WireResult<Range> ValidateRequest(ReadOnlySpan<byte> request)
    {
        var tables = PwExtVerbs.Load();
        return tables.IsOk ? ValidateRequest(request, tables.Value) : WireResult<Range>.Fail(tables.Error!);
    }

    public static WireResult<Range> ValidateRequest(ReadOnlySpan<byte> request, PwExtVerbTables tables)
    {
        ArgumentNullException.ThrowIfNull(tables);
        if (!PwExtJson.IsValid(request))
            return WireResult<Range>.Fail($"{RequestPath} is not valid JSON");
        return RequestError(new PwExtField(request.Trim(JsonWhiteSpace)), tables) is { } error
            ? WireResult<Range>.Fail(error)
            : WireResult<Range>.Ok(Range.All);
    }

    internal static string? RequestError(scoped PwExtField value, PwExtVerbTables tables)
    {
        if (value.Kind != JsKind.Object)
            return $"{RequestPath} must be an object";
        using var rest = value.Fields(rest: true);
        return VerbError(rest, tables) ?? StepError(rest.Member("step")) ?? PhiSitesError(rest.Member("phiSites"));
    }

    private static string? StepError(scoped PwExtField step)
    {
        if (!step.Exists)
            return null;
        return TextError(step, $"{RequestPath}.step", nonEmpty: true)
            ?? (step.Stats().Length > PwExtStep.MaxStepChars ? $"{RequestPath}.step is too long" : null);
    }

    private static string? PhiSitesError(scoped PwExtField sites)
    {
        if (!sites.Exists)
            return null;
        if (sites.Kind != JsKind.Array || sites.ItemCount(PhiSites.Max) > PhiSites.Max)
            return $"{RequestPath}.phiSites must be a list of at most {PhiSites.Max} site keys";
        var i = 0;
        foreach (var site in sites.EnumerateItems())
        {
            if (!site.IsString || !PhiSites.IsSiteKey(site.Text))
                return $"{RequestPath}.phiSites[{i}] must be a site key such as \"https://example.org\"";
            i++;
        }
        return null;
    }

    private static string? VerbError(scoped RequestFields value, PwExtVerbTables tables)
    {
        const string path = RequestPath;
        var verbValue = value["verb"].Value;
        if (verbValue is { Kind: JsKind.String } && tables.ModuleOf(verbValue.AsString()) is { } module)
            return ModuleError(module, value, tables);
        if (!PwExtScan.TryPropertyKey(verbValue, out var key))
            return JsText.NoDefaultValue;
        if (!Fields.TryGetValue(key, out var fields))
            return $"{path}.verb is not a supported verb";
        var verb = verbValue is { Kind: JsKind.String } ? verbValue.AsString() : null;
        if (value.FirstUnknown("verb", fields) is { } unknown)
            return $"{path} has unknown field \"{unknown}\"";
        if (verb is "tabs" or "new" && value.Has("tabId"))
            return $"{path}.tabId is not used by \"{verb}\"";
        if ((value.Has("tabId") || verb == "select") && TabIdError(value["tabId"], path) is { } tabError)
            return tabError;
        if (verb == "close" && value.Has("group"))
        {
            if (!value["group"].IsTrue)
                return $"{path}.group must be true when set";
            if (value.Has("tabId"))
                return $"{path}.group closes the whole group and takes no tabId";
        }
        return verb switch
        {
            "storage" => StorageVerbError(value, path),
            "fetch" => FetchError(value, path),
            "credential" => CredentialError(value, path),
            "dg-site" => DgSiteError(value, path),
            _ => null,
        }
            ?? (verb == "open" || (verb == "new" && value.Has("url")) ? OpenError(value, path) : null)
            ?? (verb == "upload" ? UploadError(value, path) : null)
            ?? (verb is "call" or "webmcp-call" ? CallError(value, path, verb) : null)
            ?? (verb == "click" ? AtError(value, path, tables) : null)
            ?? TargetError(value, path, verb)
            ?? TrustedError(value, path, verb)
            ?? (verb == "unmask" ? UnmaskError(value, path) : null)
            ?? (verb == "dialog" ? DialogError(value, path) : null)
            ?? (verb == "network" ? NetworkError(value, path) : null)
            ?? (verb == "press" ? PressError(value, path) : null)
            ?? (verb == "pick" ? PickError(value, path) : null)
            ?? (verb == "fill" ? FillError(value, path) : null);
    }

    private static string? StorageVerbError(scoped RequestFields value, string path)
    {
        var area = value["area"];
        if (area.Exists && !area.Is("local") && !area.Is("session"))
            return $"{path}.area must be local or session";
        var key = value["key"];
        if (key.Exists)
        {
            if (TextError(key, $"{path}.key", nonEmpty: true) is { } keyError)
                return keyError;
            if (key.Stats().Length > PwExtLimits.MaxKeyChars)
                return $"{path}.key is too long";
        }
        if (value.Has("keysOnly") && !value["keysOnly"].IsTrue)
            return $"{path}.keysOnly must be true when set";
        if (value.Has("values") && !value["values"].IsTrue)
            return $"{path}.values must be true when set";
        if (value["keysOnly"].IsTrue && (value["values"].IsTrue || key.Exists))
            return $"{path}.keysOnly takes no key and no values";
        return null;
    }

    private static string? FetchError(scoped RequestFields value, string path)
    {
        var url = value["url"];
        if (TextError(url, $"{path}.url", nonEmpty: true) is { } urlError)
            return urlError;
        if (url.Stats().Length > MaxUrlChars)
            return $"{path}.url exceeds {MaxUrlChars} characters";
        var urlText = url.Text;
        if (!urlText.StartsWith('/') && !IsWebUrl(urlText))
            return $"{path}.url must be a path that starts with / or an http or https URL";
        var method = value["method"].Value;
        if (method is not null && (method.Kind != JsKind.String || !PwExtScan.IsMethod(method.AsString())))
            return $"{path}.method must be an upper-case HTTP method";
        var body = value["body"];
        if (body.Exists)
        {
            if (TextError(body, $"{path}.body") is { } bodyError)
                return bodyError;
            if (body.Stats().Utf8Bytes > FetchMaxBodyBytes)
                return $"{path}.body exceeds {FetchMaxBodyBytes} bytes";
            if (method is null || PwExtScan.IsText(method, "GET") || PwExtScan.IsText(method, "HEAD"))
                return $"{path}.body needs a method other than GET or HEAD";
        }
        var contentType = value["contentType"];
        if (contentType.Exists)
        {
            if (TextError(contentType, $"{path}.contentType") is { } typeError)
                return typeError;
            if (contentType.Stats().Length > 128)
                return $"{path}.contentType must be a MIME type";
            var text = contentType.Text;
            var semicolon = text.IndexOf(';');
            if (!PwExtScan.IsMime(JsWhiteSpace.Trim(semicolon < 0 ? text : text[..semicolon])))
                return $"{path}.contentType must be a MIME type";
        }
        if (HeadersError(value["headers"], path) is { } headersError)
            return headersError;
        var auth = value["auth"];
        if (auth.Exists && !auth.Is("page"))
            return $"{path}.auth must be page";
        if (value.Has("values") && !value["values"].IsTrue)
            return $"{path}.values must be true when set";
        return null;
    }

    private static string? HeadersError(scoped PwExtField headers, string path)
    {
        if (!headers.Exists)
            return null;
        if (headers.Kind != JsKind.Array || headers.ItemCount(FetchMaxHeaders) > FetchMaxHeaders)
            return $"{path}.headers must be at most {FetchMaxHeaders} pairs";
        var count = headers.ItemCount(FetchMaxHeaders);
        for (var i = 0; i < count; i++)
        {
            var pair = headers.Item(i);
            if (pair.Kind != JsKind.Array || pair.ItemCount(2) != 2 || !pair.Item(0).IsString || !pair.Item(1).IsString)
                return $"{path}.headers[{i}] must be a name and a value";
            var name = pair.Item(0);
            if (name.Stats().Length > 128 || !PwExtScan.IsHeaderToken(name.Text))
                return $"{path}.headers[{i}] has a bad header name";
            if (pair.Item(1).Stats().Utf8Bytes > PwExtLimits.MaxValueBytes)
                return $"{path}.headers[{i}] value is too long";
        }
        return null;
    }

    private static bool IsDgSiteSession(string value)
    {
        if (value.Length is 0 or > 48 || !char.IsAsciiLetterOrDigit(value[0]))
            return false;
        foreach (var c in value)
        {
            if (!char.IsAsciiLetterOrDigit(c) && c is not ('.' or '_' or '-'))
                return false;
        }
        return true;
    }

    private static bool IsDgSiteId(string value)
    {
        if (value.Length is < 8 or > 64)
            return false;
        foreach (var c in value)
        {
            if (!char.IsAsciiDigit(c) && c is not (>= 'a' and <= 'f'))
                return false;
        }
        return true;
    }

    private static string? DgSiteError(scoped RequestFields value, string path)
    {
        var mode = value["mode"].Value;
        var modeText = mode is { Kind: JsKind.String } ? mode.AsString() : null;
        if (modeText is not ("ask" or "login" or "alive"))
            return $"{path}.mode must be ask, login or alive";
        var session = value["session"].Value;
        if (session is not { Kind: JsKind.String } || !IsDgSiteSession(session.AsString()))
            return $"{path}.session must be a session name";
        if (modeText == "alive")
        {
            foreach (var member in new[] { "url", "id", "instance", "site" })
            {
                if (value.Has(member))
                    return $"{path}.{member} is not used with alive";
            }
            return null;
        }
        var url = value["url"].Value;
        if (url is not { Kind: JsKind.String } || !PhiSites.IsSiteKey(url.AsString()))
            return $"{path}.url must be a site key such as \"https://example.org\"";
        var id = value["id"].Value;
        if (id is not { Kind: JsKind.String } || !IsDgSiteId(id.AsString()))
            return $"{path}.id must be 8 to 64 lower-case hex digits";
        var instance = value["instance"];
        if (!instance.IsSafeInteger || instance.Number < 0)
            return $"{path}.instance must be a non-negative integer";
        if (modeText == "login")
        {
            var site = value["site"].Value;
            return site is not { Kind: JsKind.String } || !PhiSites.IsSiteKey(site.AsString())
                ? $"{path}.site must be a site key such as \"https://example.org\""
                : null;
        }
        return value.Has("site") ? $"{path}.site is used only with login" : null;
    }

    private static string? CredentialError(scoped RequestFields value, string path)
    {
        var name = value["name"].Value;
        if (name is not { Kind: JsKind.String } || !PwExtCredentialFormat.IsName(name.AsString()))
            return $"{path}.name must be 1 to 64 lower-case letters, digits, dots, underscores or hyphens";
        var source = value["source"].Value;
        if (source is not { Kind: JsKind.String } || !Contains(PwExtCredentialFormat.Sources, source.AsString()))
            return $"{path}.source must be cookie, header, local or session";
        var key = value["key"];
        if (TextError(key, $"{path}.key", nonEmpty: true) is { } keyError)
            return keyError;
        if (key.Stats().Length > PwExtLimits.MaxKeyChars)
            return $"{path}.key is too long";
        if (source.AsString() == "header" && !PwExtScan.IsHeaderToken(key.Text))
            return $"{path}.key must be a header name";
        var jsonPath = value["path"];
        if (jsonPath.Exists)
        {
            if (TextError(jsonPath, $"{path}.path") is { } pathError)
                return pathError;
            if (jsonPath.Stats().Length > MaxPathChars || !PwExtScan.IsJsonPath(jsonPath.Text))
                return $"{path}.path must be a dotted path such as accessToken or auth.token";
        }
        return null;
    }

    private static string? OpenError(scoped RequestFields value, string path)
    {
        var url = value["url"];
        if (TextError(url, $"{path}.url", nonEmpty: true) is { } urlError)
            return urlError;
        if (url.Stats().Length > MaxUrlChars)
            return $"{path}.url exceeds {MaxUrlChars} characters";
        return IsWebUrl(url.Text) ? null : $"{path}.url must be an http or https URL";
    }

    private static string? UploadError(scoped RequestFields value, string path)
    {
        var assetId = value["assetId"];
        if (TextError(assetId, $"{path}.assetId") is { } assetError)
            return assetError;
        if (assetId.Stats().Length != 36 || !PwExtScan.IsAssetId(assetId.Text))
            return $"{path}.assetId must be a UUID";
        var fileName = value["fileName"];
        if (TextError(fileName, $"{path}.fileName", nonEmpty: true) is { } nameError)
            return nameError;
        if (fileName.Stats().Utf8Bytes > 255)
            return $"{path}.fileName must be a plain file name";
        var name = fileName.Text;
        if (name.AsSpan().IndexOfAny('/', '\\', '\0') >= 0 || name is "." or "..")
            return $"{path}.fileName must be a plain file name";
        var fileSize = value["fileSize"];
        if (!fileSize.IsSafeInteger || fileSize.Number < 0 || fileSize.Number > MaxUploadBytes)
            return $"{path}.fileSize must be 0 to {MaxUploadBytes} bytes";
        var fileType = value["fileType"];
        if (TextError(fileType, $"{path}.fileType") is { } typeError)
            return typeError;
        if (fileType.Stats().Length > 129 || !PwExtScan.IsMime(fileType.Text))
            return $"{path}.fileType must be a MIME type";
        var filePath = value["filePath"];
        if (TextError(filePath, $"{path}.filePath", nonEmpty: true) is { } pathError)
            return pathError;
        return filePath.Stats().Utf8Bytes > 4096 ? $"{path}.filePath is too long" : null;
    }

    private static string? CallError(scoped RequestFields value, string path, string verb)
    {
        var tool = value["tool"];
        if (TextError(tool, $"{path}.tool", nonEmpty: true) is { } toolError)
            return toolError;
        if (tool.Stats().Length > MaxToolNameChars)
            return $"{path}.tool exceeds {MaxToolNameChars} characters";
        if (verb == "webmcp-call" && !WebMcpFormat.IsDgToolName(tool.Text))
            return $"{path}.tool must be a dg_ tool name";
        var args = value["args"];
        if (args.Kind != JsKind.Object)
            return $"{path}.args must be an object";
        return args.StringifiedBytes() > MaxCallArgsBytes ? $"{path}.args exceeds {MaxCallArgsBytes} bytes" : null;
    }

    private static string? TargetError(scoped RequestFields value, string path, string? verb)
    {
        if (!((verb == "click" && !value.Has("at")) || verb is "fill" or "upload" or "count" or "pick"))
            return null;
        var target = value["target"];
        if (TextError(target, $"{path}.target", nonEmpty: true) is { } targetError)
            return targetError;
        return target.Stats().Utf8Bytes > PwExtLimits.MaxTargetBytes ? $"{path}.target exceeds {PwExtLimits.MaxTargetBytes} bytes" : null;
    }

    private static string? TrustedError(scoped RequestFields value, string path, string? verb)
    {
        if (value.Has("trusted") && !value["trusted"].IsTrue)
            return $"{path}.trusted must be true when set";
        return verb == "trusted" && !value["off"].IsTrue ? $"{path}.off must be true for trusted" : null;
    }

    private static string? UnmaskError(scoped RequestFields value, string path)
    {
        var off = value["off"].IsTrue;
        if (value.Has("off") && !off)
            return $"{path}.off must be true when set";
        if (off && value.Has("minutes"))
            return $"{path}.minutes is not used with off";
        var minutes = value["minutes"];
        if (!off && (!minutes.IsSafeInteger || minutes.Number < 1 || minutes.Number > UnmaskMaxMinutes))
            return $"{path}.minutes must be an integer from 1 to {UnmaskMaxMinutes}";
        return null;
    }

    private static string? DialogError(scoped RequestFields value, string path)
    {
        var answer = value["answer"];
        if (answer.Exists && !answer.Is("accept") && !answer.Is("dismiss"))
            return $"{path}.answer must be accept or dismiss";
        var text = value["text"];
        if (!text.Exists)
            return null;
        if (!answer.Is("accept"))
            return $"{path}.text is used only with answer accept";
        if (TextError(text, $"{path}.text") is { } textError)
            return textError;
        return text.Stats().Utf8Bytes > PwExtLimits.MaxValueBytes ? $"{path}.text exceeds {PwExtLimits.MaxValueBytes} bytes" : null;
    }

    private static string? NetworkError(scoped RequestFields value, string path)
    {
        var filter = value["filter"];
        if (filter.Exists)
        {
            if (TextError(filter, $"{path}.filter", nonEmpty: true) is { } filterError)
                return filterError;
            if (filter.Stats().Length > PwExtNetwork.MaxFilterChars)
                return $"{path}.filter exceeds {PwExtNetwork.MaxFilterChars} characters";
        }
        var limit = value["limit"];
        if (limit.Exists && (!limit.IsSafeInteger || limit.Number < 1 || limit.Number > PwExtNetwork.MaxLimit))
            return $"{path}.limit must be an integer from 1 to {PwExtNetwork.MaxLimit}";
        var since = value["since"];
        var clear = since.Is("clear");
        if (since.Exists && !clear && (!since.IsSafeInteger || since.Number < 0))
            return $"{path}.since must be a time in ms or clear";
        if (value.Has("values") && !value["values"].IsTrue)
            return $"{path}.values must be true when set";
        return clear && (filter.Exists || limit.Exists || value.Has("values")) ? $"{path}.since clear takes no other option" : null;
    }

    private static string? PressError(scoped RequestFields value, string path)
    {
        var key = value["key"];
        if (TextError(key, $"{path}.key", nonEmpty: true) is { } keyError)
            return keyError;
        return KeyboardKeys.ParseKeyChord(key.Text) is null ? $"{path}.key must be a key such as Enter, Tab, a or Shift+Tab" : null;
    }

    private static string? PickError(scoped RequestFields value, string path)
    {
        var pick = value["value"];
        if (TextError(pick, $"{path}.value", nonEmpty: true) is { } valueError)
            return valueError;
        return pick.Stats().Utf8Bytes > PwExtLimits.MaxValueBytes ? $"{path}.value exceeds {PwExtLimits.MaxValueBytes} bytes" : null;
    }

    private static string? FillError(scoped RequestFields value, string path)
    {
        var credential = value["credential"];
        if (credential.Exists)
        {
            if (value.Has("value") || value.Has("secret"))
                return $"{path}.credential takes no value and no secret flag";
            if (TextError(credential, $"{path}.credential", nonEmpty: true) is { } credentialError)
                return credentialError;
            return PwExtCredentialFormat.ParseRef(credential.Text).IsOk ? null : $"{path}.credential must be a stored name such as pw/example.org/login";
        }
        if (value.Has("secret") && !value["secret"].IsTrue)
            return $"{path}.secret must be true when set";
        var fill = value["value"];
        if (TextError(fill, $"{path}.value") is { } valueError)
            return valueError;
        return fill.Stats().Utf8Bytes > PwExtLimits.MaxValueBytes ? $"{path}.value exceeds {PwExtLimits.MaxValueBytes} bytes" : null;
    }

    private static bool Contains(IReadOnlyList<string> list, string text)
    {
        foreach (var item in list)
        {
            if (string.Equals(item, text, StringComparison.Ordinal))
                return true;
        }
        return false;
    }
}

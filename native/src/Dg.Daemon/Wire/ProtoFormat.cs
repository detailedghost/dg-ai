using Dg.Core.Json;
using Dg.Core.Url;

namespace Dg.Daemon.Wire;

public sealed record ProtoCliRequest(string RequestId, string Phase, string Slug, string MarkedUrl, double? TimeoutMs);

public static partial class ProtoFormat
{
    public const int MaxTimeoutMs = 900_000;
    public const int DefaultScrapeTimeoutMs = 45_000;
    public const int DefaultPlantTimeoutMs = 900_000;
    public const int MarkerUrlMaxLength = 32_000;
    public const int MarkedUrlMaxLength = MarkerUrlMaxLength + 256;
    public const int PreviewMaxChars = PwExtFormat.ProtoPreviewMaxChars;
    public const int StyleGuideMaxControls = 32;
    public const int MaxErrorChars = 2048;
    public const int MaxStatusChars = 512;

    public const string CliRequestType = "cli-proto-request";
    public const string CliResultType = "cli-proto-result";
    public const string BrowserRequestType = "proto-browser-request";
    public const string BrowserResultType = "proto-browser-result";
    public const string BrowserProgressType = "proto-browser-progress";

    private const string CliPath = "proto cli request";

    private static readonly string[] Phases = ["scrape", "plant"];
    private static readonly string[] CliRequestKeys = ["type", "requestId", "protocolVersion", "phase", "slug", "markedUrl", "timeoutMs"];

    public static string MarkedUrlForTimeout(string markedUrl)
    {
        ArgumentNullException.ThrowIfNull(markedUrl);
        if (WhatwgUrl.TryParse(markedUrl, out var url))
            return url.Href;
        var hash = markedUrl.IndexOf('#', StringComparison.Ordinal);
        return hash >= 0 ? markedUrl[..hash] : markedUrl;
    }

    public static WireResult<string> ValidateMarkedUrl(JsValue? value, string path)
    {
        ArgumentNullException.ThrowIfNull(path);
        return MarkedUrlError(value, path) is { } error ? WireResult<string>.Fail(error) : WireResult<string>.Ok(value!.AsString());
    }

    public static WireResult<ProtoCliRequest> ValidateCliRequest(JsValue? value)
    {
        if (CliRequestError(value) is { } error)
            return WireResult<ProtoCliRequest>.Fail(error);
        var timeout = WireCheck.Get(value!, "timeoutMs");
        return WireResult<ProtoCliRequest>.Ok(
            new ProtoCliRequest(
                WireCheck.Get(value!, "requestId")!.AsString(),
                WireCheck.Get(value!, "phase")!.AsString(),
                WireCheck.Get(value!, "slug")!.AsString(),
                WireCheck.Get(value!, "markedUrl")!.AsString(),
                timeout?.AsNumber()
            )
        );
    }

    private static string? CliRequestError(JsValue? value)
    {
        if (WireCheck.Record(value, CliPath) is { } recordError)
            return recordError;
        if (!PwExtScan.IsText(WireCheck.Get(value!, "type"), CliRequestType))
            return $"{CliPath}.type must be \"{CliRequestType}\"";
        var requestId = WireCheck.Get(value!, "requestId");
        if (WireCheck.Text(requestId, $"{CliPath}.requestId", nonEmpty: true) is { } idError)
            return idError;
        if (requestId!.AsString().Length > PwExtFormat.MaxRequestIdChars)
            return $"{CliPath}.requestId exceeds {PwExtFormat.MaxRequestIdChars} characters";
        var error =
            WireCheck.OneOf(WireCheck.Get(value!, "phase"), $"{CliPath}.phase", Phases)
            ?? ChatFormat.ProtoIdentifierError(WireCheck.Get(value!, "slug"), $"{CliPath}.slug")
            ?? MarkedUrlError(WireCheck.Get(value!, "markedUrl"), $"{CliPath}.markedUrl")
            ?? TimeoutError(new PwExtField(WireCheck.Get(value!, "timeoutMs")), $"{CliPath}.timeoutMs");
        if (error is not null)
            return error;
        foreach (var property in value!.Properties)
        {
            if (Array.IndexOf(CliRequestKeys, property.Key) < 0)
                return $"{CliPath} has unknown field \"{property.Key}\"";
        }
        return null;
    }

    private static string? MarkedUrlError(JsValue? value, string path)
    {
        if (WireCheck.Text(value, path, nonEmpty: true) is { } error)
            return error;
        var text = value!.AsString();
        if (text.Length > MarkedUrlMaxLength)
            return $"{path} exceeds the marker URL limit";
        return WhatwgUrl.TryParse(text, out _) ? null : $"{path} must be an http(s) URL";
    }

    private static string? TimeoutError(scoped PwExtField value, string path)
    {
        if (!value.Exists)
            return null;
        if (!value.IsFiniteNumber)
            return $"{path} must be a finite number";
        return value.Number is <= 0 or > MaxTimeoutMs ? $"{path} must be between 1 and {MaxTimeoutMs}" : null;
    }

    private static string? IdentifierError(scoped PwExtField value, string path) =>
        ChatFormat.ProtoIdentifierError(value.IsString && value.Stats().Length <= 128 ? value.Value : null, path);

    private static string? NonEmptyError(scoped PwExtField value, string path) => PwExtFormat.TextError(value, path, nonEmpty: true);
}

using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public static partial class ProtoFormat
{
    private const string DataPath = "proto browser data";
    private const string GuidePath = "style guide";
    private const string NotReadyPath = "proto not-ready error";
    private const string VerdictPath = "verdict";

    private static readonly string[] ColorSchemes = ["light", "dark"];
    private static readonly string[] ControlTags = ["input", "select", "textarea", "button"];
    private static readonly string[] NotReadyCodes = ["login-page", "redirected", "http-error", "mount-missing"];
    private static readonly string[] GuideArrays = ["typeScale", "spacing", "radii", "shadows"];
    private static readonly string[] ResultKeys = ["type", "protocolVersion", "sessionId", "token", "requestId", "ok", "data", "notReady", "error"];

    public static WireResult<Range> ValidateBrowserData(ReadOnlySpan<byte> data) => WireBody.Check(data, DataPath, BrowserDataError);

    public static WireResult<Range> ValidateStyleGuide(ReadOnlySpan<byte> guide) => WireBody.Check(guide, GuidePath, StyleGuideError);

    public static WireResult<Range> ValidateNotReadyError(ReadOnlySpan<byte> notReady) => WireBody.Check(notReady, NotReadyPath, NotReadyError);

    public static WireResult<Range> ValidateVerdict(ReadOnlySpan<byte> verdict) => WireBody.Check(verdict, VerdictPath, VerdictError);

    public static WireResult<RelayFrameCheck> ValidateFrame(string type, ReadOnlySpan<byte> frame, string path)
    {
        ArgumentNullException.ThrowIfNull(type);
        ArgumentNullException.ThrowIfNull(path);
        return type switch
        {
            BrowserRequestType => WireBody.Frame(frame, path, BrowserRequestError, null),
            BrowserResultType => WireBody.Frame(frame, path, BrowserResultError, "data"),
            BrowserProgressType => WireBody.Frame(frame, path, BrowserProgressError, null),
            _ => WireResult<RelayFrameCheck>.Fail($"{type} is not a proto relay frame"),
        };
    }

    internal static string? FrameError(string type, JsValue frame, string path) =>
        type switch
        {
            BrowserRequestType => WireBody.Tree(frame, path, BrowserRequestError),
            BrowserResultType => WireBody.Tree(frame, path, BrowserResultError),
            _ => WireBody.Tree(frame, path, BrowserProgressError),
        };

    private static string? BrowserRequestError(scoped RequestFields frame, string path) =>
        WireBody.RequestIdError(frame["requestId"], $"{path}.requestId", "proto requestId exceeds 128 characters")
        ?? WireCheck.OneOf(frame["phase"], $"{path}.phase", Phases)
        ?? IdentifierError(frame["slug"], $"{path}.slug")
        ?? MarkedUrlError(frame["markedUrl"].IsString ? frame["markedUrl"].Value : null, $"{path}.markedUrl")
        ?? TimeoutError(frame["timeoutMs"], $"{path}.timeoutMs");

    private static string? BrowserResultError(scoped RequestFields frame, string path)
    {
        if (WireBody.RequestIdError(frame["requestId"], $"{path}.requestId", "proto requestId exceeds 128 characters") is { } idError)
            return idError;
        var ok = frame["ok"];
        if (!ok.IsBoolean)
            return "proto result.ok must be a boolean";
        if (ok.IsTrue)
        {
            if (frame.Has("error") || frame.Has("notReady"))
                return "successful proto result must not contain an error or notReady";
            if (BrowserDataError(frame["data"]) is { } dataError)
                return dataError;
        }
        else
        {
            if (frame.Has("data"))
                return "failed proto result must not contain data";
            if (frame.Has("error") == frame.Has("notReady"))
                return "failed proto result must contain exactly one of error or notReady";
            if (frame.Has("error"))
            {
                var error = frame["error"];
                if (NonEmptyError(error, "proto result.error") is { } errorError)
                    return errorError;
                if (error.Stats().Length > MaxErrorChars)
                    return $"proto result.error exceeds {MaxErrorChars} characters";
            }
            else if (NotReadyError(frame["notReady"]) is { } notReadyError)
                return notReadyError;
        }
        return frame.FirstUnknown(ResultKeys) is null ? null : "unknown proto result field";
    }

    private static string? BrowserProgressError(scoped RequestFields frame, string path)
    {
        if (WireBody.RequestIdError(frame["requestId"], $"{path}.requestId", "proto requestId exceeds 128 characters") is { } idError)
            return idError;
        var status = frame["status"];
        if (NonEmptyError(status, $"{path}.status") is { } statusError)
            return statusError;
        return status.Stats().Length > MaxStatusChars ? $"proto progress status exceeds {MaxStatusChars} characters" : null;
    }

    private static string? BrowserDataError(scoped PwExtField value)
    {
        if (value.Kind != JsKind.Object)
            return $"{DataPath} must be an object";
        using var data = value.Fields(rest: false);
        var kind = data["kind"];
        if (kind.Is("style-guide"))
            return StyleGuideError(data["styleGuide"]);
        if (!kind.Is("verdict"))
            return $"{DataPath}.kind must be \"style-guide\" or \"verdict\"";
        if (VerdictError(data["verdict"]) is { } verdictError)
            return verdictError;
        if (!data.Has("previewDataUrl"))
            return null;
        var preview = data["previewDataUrl"];
        if (NonEmptyError(preview, $"{DataPath}.previewDataUrl") is { } previewError)
            return previewError;
        if (preview.Stats().Length > PreviewMaxChars)
            return $"{DataPath}.previewDataUrl exceeds {PreviewMaxChars} characters";
        return IsPreviewDataUrl(preview) ? null : $"{DataPath}.previewDataUrl must be a PNG or JPEG data URL";
    }

    private static string? StyleGuideError(scoped PwExtField value)
    {
        if (value.Kind != JsKind.Object)
            return $"{GuidePath} must be an object";
        using var guide = value.Fields(rest: false);
        return MetaError(guide["meta"]) ?? TokensError(guide["tokens"]) ?? ComponentsError(guide["components"]) ?? ControlsError(guide);
    }

    private static string? MetaError(scoped PwExtField value)
    {
        const string path = $"{GuidePath}.meta";
        if (value.Kind != JsKind.Object)
            return $"{path} must be an object";
        using var meta = value.Fields(rest: false);
        if (PwExtFormat.TextError(meta["url"], $"{path}.url") is { } urlError)
            return urlError;
        if (!meta["scrapedAt"].IsFiniteNumber)
            return $"{path}.scrapedAt must be a finite number";
        if (!meta["sameOrigin"].IsBoolean)
            return $"{path}.sameOrigin must be a boolean";
        return meta.Has("colorScheme") ? WireCheck.OneOf(meta["colorScheme"], $"{path}.colorScheme", ColorSchemes) : null;
    }

    private static string? TokensError(scoped PwExtField value)
    {
        const string path = $"{GuidePath}.tokens";
        if (value.Kind != JsKind.Object)
            return $"{path} must be an object";
        using var tokens = value.Fields(rest: false);
        var error =
            StringRecordError(tokens["customProps"], $"{path}.customProps")
            ?? StringArrayError(tokens["colors"], $"{path}.colors", nonEmpty: true)
            ?? PwExtFormat.TextError(tokens["fontStack"], $"{path}.fontStack");
        if (error is not null)
            return error;
        foreach (var name in GuideArrays)
        {
            if (StringArrayError(tokens[name], $"{path}.{name}", nonEmpty: false) is { } arrayError)
                return arrayError;
        }
        return null;
    }

    private static string? ComponentsError(scoped PwExtField value)
    {
        const string path = $"{GuidePath}.components";
        if (value.Kind != JsKind.Object)
            return $"{path} must be an object";
        using var components = value.Fields(rest: false);
        return StringRecordError(components["button"], $"{path}.button")
            ?? StringRecordError(components["input"], $"{path}.input")
            ?? StringRecordError(components["link"], $"{path}.link")
            ?? (components.Has("select") ? StringRecordError(components["select"], $"{path}.select") : null)
            ?? (components.Has("textarea") ? StringRecordError(components["textarea"], $"{path}.textarea") : null);
    }

    private static string? ControlsError(scoped RequestFields guide)
    {
        const string path = $"{GuidePath}.controls";
        if (!guide.Has("controls"))
            return null;
        var controls = guide["controls"];
        if (controls.Kind != JsKind.Array)
            return $"{path} must be an array";
        if (controls.ItemCount(StyleGuideMaxControls) > StyleGuideMaxControls)
            return $"{path} must contain at most {StyleGuideMaxControls} entries";
        var index = 0;
        foreach (var control in controls.EnumerateItems())
        {
            if (ControlError(control, $"{path}[{index++}]") is { } error)
                return error;
        }
        return null;
    }

    private static string? ControlError(scoped PwExtField value, string path)
    {
        if (value.Kind != JsKind.Object)
            return $"{path} must be an object";
        using var control = value.Fields(rest: false);
        return WireCheck.OneOf(control["tag"], $"{path}.tag", ControlTags)
            ?? (control.Has("type") ? PwExtFormat.TextError(control["type"], $"{path}.type") : null)
            ?? PwExtFormat.TextError(control["classes"], $"{path}.classes")
            ?? (control.Has("wrapperClasses") ? PwExtFormat.TextError(control["wrapperClasses"], $"{path}.wrapperClasses") : null);
    }

    private static string? StringRecordError(scoped PwExtField value, string path)
    {
        if (value.Kind != JsKind.Object)
            return $"{path} must be an object";
        using var record = value.Fields(rest: false);
        for (var i = 0; i < record.Count; i++)
        {
            if (PwExtFormat.TextError(record.ValueAt(i), $"{path}.{record.KeyAt(i)}") is { } error)
                return error;
        }
        return null;
    }

    private static string? StringArrayError(scoped PwExtField value, string path, bool nonEmpty)
    {
        if (value.Kind != JsKind.Array || (nonEmpty && value.ItemCount(1) == 0))
            return $"{path} must be {(nonEmpty ? "a non-empty " : "an ")}array";
        var index = 0;
        foreach (var item in value.EnumerateItems())
        {
            if (PwExtFormat.TextError(item, $"{path}[{index++}]") is { } error)
                return error;
        }
        return null;
    }

    private static string? NotReadyError(scoped PwExtField value)
    {
        if (value.Kind != JsKind.Object)
            return $"{NotReadyPath} must be an object";
        using var notReady = value.Fields(rest: false);
        if (WireCheck.OneOf(notReady["code"], $"{NotReadyPath}.code", NotReadyCodes) is { } codeError)
            return codeError;
        var message = notReady["message"];
        if (NonEmptyError(message, $"{NotReadyPath}.message") is { } messageError)
            return messageError;
        if (message.Stats().Length > 2048)
            return $"{NotReadyPath}.message exceeds 2048 characters";
        var landed = notReady["landedUrl"];
        if (NonEmptyError(landed, $"{NotReadyPath}.landedUrl") is { } landedError)
            return landedError;
        return landed.Stats().Length > 4096 ? $"{NotReadyPath}.landedUrl exceeds 4096 characters" : null;
    }

    private static string? VerdictError(scoped PwExtField value)
    {
        if (value.Kind != JsKind.Object)
            return $"{VerdictPath} must be an object";
        using var verdict = value.Fields(rest: false);
        var error =
            IdentifierError(verdict["slug"], $"{VerdictPath}.slug")
            ?? IdentifierError(verdict["selectedKey"], $"{VerdictPath}.selectedKey")
            ?? (verdict["ts"].IsFiniteNumber ? null : $"{VerdictPath}.ts must be a finite number");
        if (error is not null)
            return error;
        var hasFeedback = verdict.Has("feedback");
        var hasNotes = verdict.Has("notes");
        var action = verdict["action"];
        if (action.Is("approve"))
        {
            if (hasFeedback)
                return "approve verdicts must not include feedback";
            return hasNotes ? NonEmptyError(verdict["notes"], $"{VerdictPath}.notes") : null;
        }
        if (action.Is("reject"))
        {
            if (hasNotes)
                return "reject verdicts must not include notes";
            if (!hasFeedback)
                return "reject verdicts must include feedback";
            return NonEmptyError(verdict["feedback"], $"{VerdictPath}.feedback");
        }
        if (action.Is("tweak"))
            return hasFeedback ? "tweak verdicts must not include feedback" : NonEmptyError(verdict["notes"], $"{VerdictPath}.notes");
        return $"{VerdictPath}.action must be \"approve\", \"reject\", or \"tweak\"";
    }

    private static bool IsPreviewDataUrl(scoped PwExtField value)
    {
        var scan = new PreviewScan();
        if (value.IsRaw)
        {
            var units = new JsonStringUnits(value.RawStringBody);
            while (units.MoveNext(out var unit))
            {
                if (!scan.Next(unit))
                    return false;
            }
        }
        else
        {
            foreach (var unit in value.Text)
            {
                if (!scan.Next(unit))
                    return false;
            }
        }
        return scan.Accepts;
    }

    /// <summary>A hand scanner for <c>/^data:image\/(?:png|jpeg);base64,[a-z0-9+/]+={0,2}$/i</c>.</summary>
    private struct PreviewScan
    {
        private const string Png = "data:image/png;base64,";
        private const string Jpeg = "data:image/jpeg;base64,";
        private const int Shared = 11;

        private string? _prefix;
        private int _at;
        private int _body;
        private int _padding;

        public readonly bool Accepts => _prefix is not null && _at == _prefix.Length && _body > 0;

        public bool Next(char unit)
        {
            var lower = unit is >= 'A' and <= 'Z' ? (char)(unit + 32) : unit;
            if (_prefix is null || _at < _prefix.Length)
            {
                if (_at == Shared)
                    _prefix = lower switch
                    {
                        'p' => Png,
                        'j' => Jpeg,
                        _ => null,
                    };
                if ((_at < Shared ? Png[_at] : _prefix?[_at]) != lower)
                    return false;
                _at++;
                return true;
            }
            if (lower == '=')
            {
                if (_body == 0 || _padding == 2)
                    return false;
                _padding++;
                return true;
            }
            if (_padding > 0 || !(lower is (>= 'a' and <= 'z') or (>= '0' and <= '9') or '+' or '/'))
                return false;
            _body++;
            return true;
        }
    }
}

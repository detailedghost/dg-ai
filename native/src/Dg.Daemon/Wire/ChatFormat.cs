using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public static partial class ChatFormat
{
    public const int ProtocolVersion = 1;
    public const int MaxPayloadBytes = 1_048_576;
    public const int MaxMessageBodyBytes = 262_144;
    public const int MaxManifestBytes = 65_536;
    public const long MaxAssetBytes = 26_214_400;
    public const int DefaultPort = 47823;
    public const int PortFallbackCount = 9;
    public const string MarkerKey = "_chat";
    public const string CodeKey = "_chatcode";
    public const string HealthPath = "/healthz";
    public const string LegacyHealthPath = "/health";
    public const string StartPath = "/start";
    public const string StatusPath = "/status";
    public const string WsPath = "/ws";
    public const string CliPath = "/cli";
    public const string AssetsPath = "/assets";
    public const string JobsPath = "/jobs";
    public const string ServiceApiCredentialsPath = "/service-api/v1/credentials";
    public const string OverwatchSessionId = "__overwatch__";
    public const int OverwatchMaxLanes = 100;
    public const int OverwatchMaxMerges = 100;
    public const int OverwatchMrMaxLength = 80;
    public const int OverwatchEtaMaxLength = 80;
    public const int OverwatchNextMaxLength = 200;
    public const int OverwatchUrlMaxLength = 2_048;
    public const int OverwatchMergeTitleMaxLength = 200;

    private static readonly string[] HandFrameTypes =
    [
        "user-message",
        "ack",
        "agent-message",
        "progress",
        "command-invocation",
        "command-result",
        "manifest-publish",
        "session-list",
        "session-create",
        "session-pending",
        "keepalive",
        "session-close",
        "session-disconnect",
        "session-closed",
        "session-disconnected",
        "history-request",
        "history-response",
        "config-get",
        "config-set",
        "error",
        "config-result",
        "overwatch-state",
        "overwatch-open",
        "overwatch-open-result",
        "pw-ext-credential-store",
        "pw-ext-credential-stored",
        "pw-ext-credential-read",
        "pw-ext-credential-value",
        "pw-ext-stop",
        "phi-sites",
    ];

    private static readonly string[] HandInboundTypes =
    [
        "user-message",
        "command-invocation",
        "session-create",
        "session-close",
        "session-disconnect",
        "keepalive",
        "history-request",
        "config-get",
        "config-set",
        "overwatch-open-result",
        "pw-ext-credential-store",
        "pw-ext-credential-read",
        "pw-ext-stop",
    ];

    public static IReadOnlyList<string> FrameTypes { get; } = Array.AsReadOnly(HandFrameTypes);

    public static IReadOnlyList<string> InboundTypes { get; } = Array.AsReadOnly(HandInboundTypes);

    internal static bool IsFrameType(string type) => Array.IndexOf(HandFrameTypes, type) >= 0;

    internal static bool IsInboundType(string type) => Array.IndexOf(HandInboundTypes, type) >= 0;

    public static WireResult<string> ValidateIsoTimestamp(JsValue? value, string path) =>
        IsoError(value, path) is { } error ? WireResult<string>.Fail(error) : WireResult<string>.Ok(value!.AsString());

    public static WireResult<string> ValidateProtoIdentifier(JsValue? value, string path = "prototype identifier") =>
        ProtoIdentifierError(value, path) is { } error
            ? WireResult<string>.Fail(error)
            : WireResult<string>.Ok(value!.AsString());

    public static WireResult<JsValue> ValidateOverwatchLane(JsValue? value, string path = "overwatch lane") =>
        Wrap(LaneError(value, path), value);

    public static WireResult<JsValue> ValidateOverwatchLaneUpdate(JsValue? value, string path = "overwatch lane update") =>
        Wrap(LaneUpdateError(value, path), value);

    public static WireResult<JsValue> ValidateOverwatchMerge(JsValue? value, string path = "overwatch merge") =>
        Wrap(MergeError(value, path), value);

    public static WireResult<JsValue> ValidateOverwatchAction(JsValue? value, string path = "overwatch action") =>
        Wrap(ActionError(value, path), value);

    public static WireResult<JsValue> ValidateCommandManifest(JsValue? value, string path = "command manifest") =>
        Wrap(ManifestError(value, path), value);

    public static WireResult<JsValue> ValidateSessionBootstrap(JsValue? value) =>
        Wrap(SessionBootstrapError(value), value);

    public static WireResult<JsValue> ValidateSessionAdopt(JsValue? value) => Wrap(SessionAdoptError(value), value);

    public static bool IsLinkFrame(JsValue? value) =>
        value is { Kind: JsKind.Object }
        && WireCheck.Get(value, "type") is { Kind: JsKind.String } type
        && type.AsString().StartsWith("link-", StringComparison.Ordinal);

    public static WireResult<string> ValidateLinkFrame(JsValue? value)
    {
        if (WireCheck.Record(value, "link frame") is { } error)
            return WireResult<string>.Fail(error);
        var type = WireCheck.Get(value!, "type");
        return WireCheck.OneOf(type, "link frame.type", LinkFrameTypes) is { } typeError
            ? WireResult<string>.Fail(typeError)
            : WireResult<string>.Ok(type!.AsString());
    }

    internal static string? ProtoIdentifierError(JsValue? value, string path) =>
        value is { Kind: JsKind.String } && WireScan.IsProtoIdentifier(value.AsString())
            ? null
            : $"{path} must match ^[A-Za-z0-9][A-Za-z0-9_-]{{0,127}}$ (1-128 letters, digits, underscores, or hyphens; starts alphanumeric)";

    private static readonly string[] LinkFrameTypes = ["link-ready", "link-ping"];

    private static WireResult<JsValue> Wrap(string? error, JsValue? value) =>
        error is null ? WireResult<JsValue>.Ok(value!) : WireResult<JsValue>.Fail(error);
}

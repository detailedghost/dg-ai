using Dg.Core.Credentials;
using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public sealed record ValidatedFrame
{
    private readonly JsValue _frame;

    internal ValidatedFrame(string type, string sessionId, double protocolVersion, Secret? token, JsValue frame)
    {
        Type = type;
        SessionId = sessionId;
        ProtocolVersion = protocolVersion;
        Token = token;
        _frame = frame;
    }

    public string Type { get; }

    public string SessionId { get; }

    public double ProtocolVersion { get; }

    public Secret? Token { get; }

    public JsValue? Member(string name)
    {
        ArgumentNullException.ThrowIfNull(name);
        return WireCheck.Get(_frame, name);
    }
}

public sealed record PwExtCredentialStore
{
    internal PwExtCredentialStore(
        string sessionId,
        Secret token,
        string requestId,
        string site,
        string name,
        Secret value,
        JsValue meta
    )
    {
        SessionId = sessionId;
        Token = token;
        RequestId = requestId;
        Site = site;
        Name = name;
        Value = value;
        Meta = meta;
    }

    public string SessionId { get; }

    public Secret Token { get; }

    public string RequestId { get; }

    public string Site { get; }

    public string Name { get; }

    public Secret Value { get; }

    public JsValue Meta { get; }
}

public static class ChatFrame
{
    public static WireResult<PwExtCredentialStore> ReadCredentialStore(JsValue? value)
    {
        var validated = Validate(value);
        if (!validated.IsOk)
            return WireResult<PwExtCredentialStore>.Fail(validated.Error!);
        var frame = validated.Value;
        if (frame.Type != "pw-ext-credential-store")
            return WireResult<PwExtCredentialStore>.Fail("chat frame.type is not pw-ext-credential-store");
        return WireResult<PwExtCredentialStore>.Ok(
            new PwExtCredentialStore(
                frame.SessionId,
                frame.Token!,
                frame.Member("requestId")!.AsString(),
                frame.Member("site")!.AsString(),
                frame.Member("name")!.AsString(),
                new Secret(frame.Member("value")!.AsString()),
                frame.Member("meta")!
            )
        );
    }

    public static IReadOnlyList<string> FrameTypes => ChatFormat.FrameTypes;

    public static IReadOnlyList<string> InboundTypes => ChatFormat.InboundTypes;

    public static WireResult<ValidatedFrame> Validate(JsValue? value)
    {
        const string path = "chat frame";
        if (WireCheck.Record(value, path) is { } recordError)
            return WireResult<ValidatedFrame>.Fail(recordError);
        var typeValue = WireCheck.Get(value!, "type");
        if (typeValue is not { Kind: JsKind.String } || !IsFrameType(typeValue.AsString()))
        {
            return WireResult<ValidatedFrame>.Fail(
                JsText.TryToJsString(typeValue, out var shown)
                    ? $"{path}.type must be one of the ratified discriminants, got {shown}"
                    : JsText.NoDefaultValue
            );
        }
        var type = typeValue.AsString();
        var sessionId = WireCheck.Get(value!, "sessionId");
        var protocolVersion = WireCheck.Get(value!, "protocolVersion");
        if (
            (WireCheck.Text(sessionId, $"{path}.sessionId", nonEmpty: true)
            ?? WireCheck.Number(protocolVersion, $"{path}.protocolVersion"))
            is { } envelopeError
        )
            return WireResult<ValidatedFrame>.Fail(envelopeError);
        Secret? token = null;
        if (IsInbound(type))
        {
            var held = WireCheck.Get(value!, "token");
            if (WireCheck.Text(held, $"{path}.token", nonEmpty: true) is { } tokenError)
                return WireResult<ValidatedFrame>.Fail(tokenError);
            token = new Secret(held!.AsString());
        }
        else if (WireCheck.Has(value!, "token"))
            return WireResult<ValidatedFrame>.Fail($"{path}.token must not be present on outbound \"{type}\" frames");
        if (ChatFormat.BodyError(type, value!, path) is { } bodyError)
            return WireResult<ValidatedFrame>.Fail(bodyError);
        if (JsJson.ByteCount(value!) > ChatFormat.MaxPayloadBytes)
            return WireResult<ValidatedFrame>.Fail($"{path} exceeds CHAT_MAX_PAYLOAD_BYTES ({ChatFormat.MaxPayloadBytes})");
        return WireResult<ValidatedFrame>.Ok(
            new ValidatedFrame(type, sessionId!.AsString(), protocolVersion!.AsNumber(), token, value!)
        );
    }

    private static bool IsFrameType(string type) => ChatFormat.IsFrameType(type) || RelayWire.IsRelayType(type);

    private static bool IsInbound(string type) => ChatFormat.IsInboundType(type) || RelayWire.IsInbound(type);
}

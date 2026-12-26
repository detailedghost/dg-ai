using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public static partial class ChatFormat
{
    private static readonly string[] ProgressStates = ["running", "awaiting-input", "agent-gone"];
    private static readonly string[] Roles = ["orchestrator", "agent"];
    private static readonly string[] Presences = ["cli", "gone", "idle"];

    internal static string? BodyError(string type, JsValue frame, string path)
    {
        switch (type)
        {
            case "user-message":
                return WireCheck.Text(Field(frame, "messageId"), $"{path}.messageId", nonEmpty: true)
                    ?? WireCheck.Text(Field(frame, "body"), $"{path}.body")
                    ?? (Field(frame, "subagentName") is { } name ? ProtoIdentifierError(name, $"{path}.subagentName") : null);
            case "ack":
                return WireCheck.Text(Field(frame, "messageId"), $"{path}.messageId", nonEmpty: true);
            case "agent-message":
                return WireCheck.Text(Field(frame, "body"), $"{path}.body")
                    ?? (Field(frame, "attachmentId") is { } attachment ? WireCheck.Text(attachment, $"{path}.attachmentId", nonEmpty: true) : null);
            case "progress":
                return WireCheck.OneOf(Field(frame, "state"), $"{path}.state", ProgressStates);
            case "command-invocation":
                return WireCheck.Text(Field(frame, "commandLabel"), $"{path}.commandLabel", nonEmpty: true)
                    ?? WireCheck.Record(Field(frame, "params"), $"{path}.params");
            case "command-result":
                return WireCheck.Bool(Field(frame, "ok"), $"{path}.ok")
                    ?? (Field(frame, "output") is { } output ? WireCheck.Text(output, $"{path}.output") : null)
                    ?? (Field(frame, "error") is { } error ? WireCheck.Text(error, $"{path}.error") : null);
            case "manifest-publish":
                return ManifestError(Field(frame, "commands"), $"{path}.commands");
            case "session-list":
                return SessionListError(Field(frame, "sessions"), path);
            case "session-create":
                return WireCheck.OneOf(Field(frame, "role"), $"{path}.role", Roles)
                    ?? (Field(frame, "workset") is { } workset ? WireCheck.Text(workset, $"{path}.workset", nonEmpty: true) : null)
                    ?? (
                        Field(frame, "agentIdentity") is { } identity
                            ? WireCheck.Text(identity, $"{path}.agentIdentity", nonEmpty: true)
                            : null
                    );
            case "session-pending":
                var newSession = Field(frame, "newSession");
                return WireCheck.Record(newSession, $"{path}.newSession")
                    ?? WireCheck.Text(Field(newSession!, "sessionId"), $"{path}.newSession.sessionId", nonEmpty: true)
                    ?? WireCheck.Text(Field(newSession!, "token"), $"{path}.newSession.token", nonEmpty: true);
            case "keepalive" or "session-close" or "session-disconnect" or "session-closed" or "session-disconnected" or "history-request":
                return null;
            case "history-response":
                return Field(frame, "messages") is { Kind: JsKind.Array } ? null : $"{path}.messages must be an array";
            case "config-get":
                return WireCheck.Text(Field(frame, "key"), $"{path}.key", nonEmpty: true);
            case "config-set":
                return WireCheck.Text(Field(frame, "key"), $"{path}.key", nonEmpty: true)
                    ?? (WireCheck.Has(frame, "value") ? null : $"{path}.value is required");
            case "error":
                return WireCheck.Text(Field(frame, "message"), $"{path}.message", nonEmpty: true)
                    ?? (
                        Field(frame, "code") is { } code && !(code.Kind == JsKind.String && code.AsString() == "invalid-session")
                            ? $"{path}.code is not a known error code"
                            : null
                    );
            case "config-result":
                return WireCheck.Text(Field(frame, "key"), $"{path}.key", nonEmpty: true)
                    ?? (Field(frame, "error") is { } resultError ? WireCheck.Text(resultError, $"{path}.error") : null);
            case "pw-ext-credential-store":
                return PwExtCredentialFormat.StoreError(frame, path);
            case "pw-ext-credential-stored":
                return PwExtCredentialFormat.StoredError(frame, path);
            case "pw-ext-credential-read":
                return PwExtCredentialFormat.ReadError(frame, path);
            case "pw-ext-credential-value":
                return PwExtCredentialFormat.ValueError(frame, path);
            case "pw-ext-stop":
                return WireCheck.Text(Field(frame, "token"), $"{path}.token", nonEmpty: true);
            case "phi-sites":
                return PhiSitesFrameError(frame, path);
            case "overwatch-state":
                return OverwatchSessionIdError(Field(frame, "sessionId"), $"{path}.sessionId")
                    ?? BoardError(Field(frame, "board"), $"{path}.board");
            case "overwatch-open":
                return OverwatchSessionIdError(Field(frame, "sessionId"), $"{path}.sessionId")
                    ?? WireCheck.Text(Field(frame, "requestId"), $"{path}.requestId", nonEmpty: true);
            case "overwatch-open-result":
                return OpenResultError(frame, path);
            default:
                return RelayWire.IsRelayType(type)
                    ? RelayWire.Validate(type, frame, path).Error
                    : $"{path}.type \"{type}\" is not a ratified discriminant";
        }
    }

    private static JsValue? Field(JsValue record, string name) => WireCheck.Get(record, name);

    private static string? PhiSitesFrameError(JsValue frame, string path)
    {
        if (WireCheck.Bool(Field(frame, "readable"), $"{path}.readable") is { } readableError)
            return readableError;
        if (Field(frame, "sites") is not { Kind: JsKind.Array } sites || sites.Items.Count > PhiSites.Max)
            return $"{path}.sites must be a list of at most {PhiSites.Max} site keys";
        for (var i = 0; i < sites.Items.Count; i++)
        {
            if (sites.Items[i] is not { Kind: JsKind.String } site || !PhiSites.IsSiteKey(site.AsString()))
                return $"{path}.sites[{i}] must be a site key such as \"https://example.org\"";
        }
        return !Field(frame, "readable")!.AsBoolean() && sites.Items.Count > 0 ? $"{path}.sites must be empty when readable is false" : null;
    }

    private static string? OverwatchSessionIdError(JsValue? value, string path) =>
        value is { Kind: JsKind.String } && value.AsString() == OverwatchSessionId ? null : $"{path} must be \"{OverwatchSessionId}\"";

    private static string? OpenResultError(JsValue frame, string path)
    {
        if (
            (WireCheck.Text(Field(frame, "requestId"), $"{path}.requestId", nonEmpty: true)
            ?? WireCheck.Bool(Field(frame, "ok"), $"{path}.ok"))
            is { } head
        )
            return head;
        var error = Field(frame, "error");
        if (error is not null && WireCheck.Text(error, $"{path}.error", nonEmpty: true) is { } errorText)
            return errorText;
        return !Field(frame, "ok")!.AsBoolean() && error is null ? $"{path}.error is required when ok is false" : null;
    }

    private static string? SessionListError(JsValue? sessions, string path)
    {
        if (sessions is not { Kind: JsKind.Array })
            return $"{path}.sessions must be an array";
        for (var i = 0; i < sessions.Items.Count; i++)
        {
            if (SessionSummaryError(sessions.Items[i], $"{path}.sessions[{i}]") is { } error)
                return error;
        }
        return null;
    }

    private static string? SessionSummaryError(JsValue? value, string path)
    {
        if (
            (WireCheck.Record(value, path)
            ?? WireCheck.Text(Field(value!, "sessionId"), $"{path}.sessionId", nonEmpty: true)
            ?? WireCheck.Text(Field(value!, "agentIdentity"), $"{path}.agentIdentity", nonEmpty: true)
            ?? WireCheck.OneOf(Field(value!, "role"), $"{path}.role", Roles))
            is { } head
        )
            return head;
        return (Field(value!, "friendlyName") is { } friendly ? WireCheck.Text(friendly, $"{path}.friendlyName", nonEmpty: true) : null)
            ?? (Field(value!, "workset") is { } workset ? WireCheck.Text(workset, $"{path}.workset", nonEmpty: true) : null)
            ?? (Field(value!, "presence") is { } presence ? WireCheck.OneOf(presence, $"{path}.presence", Presences) : null);
    }
}

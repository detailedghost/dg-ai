using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

internal static class PwExtWireRunner
{
    public static Outcome Run(WireRow row)
    {
        var bytes = PwExtFixtures.InputBytes(row);
        return row.Primary switch
        {
            "pw-ext-format/validatePwExtRequest" => Checked(PwExtFormat.ValidateRequest(bytes)),
            "pw-ext-format/validatePwExtCliRequest" => Checked(PwExtFormat.ValidateCliRequest(bytes)),
            "pw-ext-format/validatePwExtCliCancel" => Checked(PwExtFormat.ValidateCliCancel(bytes)),
            "pw-ext-step/pwExtStep" => Step(PwExtStep.Step(bytes)),
            "keyboard-keys/parseKeyChord" => ParseChord(row.Parsed()!.AsString()),
            "keyboard-keys/normalizeKey" => Text(KeyboardKeys.NormalizeKey(row.Parsed()!.AsString())),
            "pw-ext-format/isPwExtSecretTooShort" => Flag(PwExtFormat.IsSecretTooShort(row.Parsed()!.AsString())),
            "pw-ext-format/isPwExtWebUrl" => Flag(PwExtFormat.IsWebUrl(row.Parsed()!.AsString())),
            "phi-sites/isSiteKey" => Flag(PhiSites.IsSiteKey(row.Parsed()!.AsString())),
            "relay-features/PW_EXT_RELAY" => Relay(),
            var name => Constant(name),
        };
    }

    public static Outcome Chat(WireRow row)
    {
        var frame = row.Json.At("frame");
        return row.Json.Text("validator") switch
        {
            "chat-frame" => FromChat(ChatFrame.Validate(frame)),
            "cli-request:pw-ext" => Checked(PwExtFormat.ValidateCliRequest(JsJson.Stringify(frame))),
            "cli-cancel:pw-ext" => Checked(PwExtFormat.ValidateCliCancel(JsJson.Stringify(frame))),
            var other => throw new InvalidOperationException($"the runner has no validator {other}"),
        };
    }

    public static Outcome ChatFromInput(WireRow row)
    {
        var bytes = PwExtFixtures.InputBytes(row);
        return row.Json.Text("validator") switch
        {
            "chat-frame" => JsJson.TryParse(bytes, out var frame) ? FromChat(ChatFrame.Validate(frame)) : new Outcome(false, "parse"),
            "cli-request:pw-ext" => Checked(PwExtFormat.ValidateCliRequest(bytes)),
            "cli-cancel:pw-ext" => Checked(PwExtFormat.ValidateCliCancel(bytes)),
            var other => throw new InvalidOperationException($"the runner has no validator {other}"),
        };
    }

    private static Outcome FromChat(WireResult<ValidatedFrame> result) =>
        result.IsOk ? new Outcome(true, null) : new Outcome(false, result.Error);

    private static Outcome Checked(WireResult<Range> result) =>
        result.IsOk ? new Outcome(true, null) : new Outcome(false, result.Error);

    private static Outcome Step(WireResult<string> result) =>
        result.IsOk ? new Outcome(true, null, Build(w => w.WriteStringValue(result.Value))) : new Outcome(false, result.Error);

    private static Outcome Text(string text) => new(true, null, Build(w => w.WriteStringValue(text)));

    private static Outcome Flag(bool accepted) => new(accepted, null, Build(w => w.WriteBooleanValue(accepted)));

    private static Outcome ParseChord(string text)
    {
        var chord = KeyboardKeys.ParseKeyChord(text);
        return new Outcome(
            chord is not null,
            null,
            Build(w =>
            {
                if (chord is null)
                {
                    w.WriteNullValue();
                    return;
                }
                w.WriteStartObject();
                w.WriteString("key", chord.Key);
                w.WriteStartArray("modifiers");
                foreach (var modifier in chord.Modifiers)
                    w.WriteStringValue(modifier);
                w.WriteEndArray();
                w.WriteEndObject();
            })
        );
    }

    private static Outcome Relay()
    {
        var feature = RelayFeatures.PwExt;
        return new Outcome(
            true,
            null,
            Build(w =>
            {
                w.WriteStartObject();
                w.WriteString("name", feature.Name);
                w.WriteStartObject("frames");
                foreach (var (role, type) in feature.Frames)
                    w.WriteString(role, type);
                w.WriteEndObject();
                w.WriteStartArray("inbound");
                foreach (var type in feature.Inbound)
                    w.WriteStringValue(type);
                w.WriteEndArray();
                w.WriteEndObject();
            })
        );
    }

    private static Outcome Constant(string export)
    {
        IReadOnlyList<int>? list = export switch
        {
            "pw-ext-format/PW_EXT_MIN_EXTENSION_VERSION" => PwExtFormat.MinExtensionVersion,
            "pw-ext-format/PW_EXT_STEP_EXTENSION_VERSION" => PwExtFormat.StepExtensionVersion,
            _ => null,
        };
        if (list is not null)
            return new Outcome(true, null, Build(w =>
            {
                w.WriteStartArray();
                foreach (var part in list)
                    w.WriteNumberValue(part);
                w.WriteEndArray();
            }));
        long number = export switch
        {
            "pw-ext-limits/PW_EXT_MAX_TARGET_BYTES" => PwExtLimits.MaxTargetBytes,
            "pw-ext-limits/PW_EXT_MAX_VALUE_BYTES" => PwExtLimits.MaxValueBytes,
            "pw-ext-limits/PW_EXT_MAX_KEY_CHARS" => PwExtLimits.MaxKeyChars,
            "pw-ext-limits/PW_EXT_MAX_TAB_ID" => PwExtLimits.MaxTabId,
            "pw-ext-step/PW_EXT_MAX_STEP_CHARS" => PwExtStep.MaxStepChars,
            "pw-ext-format/PW_EXT_DEFAULT_TIMEOUT_MS" => PwExtFormat.DefaultTimeoutMs,
            "pw-ext-format/PW_EXT_MAX_TIMEOUT_MS" => PwExtFormat.MaxTimeoutMs,
            "pw-ext-format/PW_EXT_MAX_TEXT_CHARS" => PwExtFormat.MaxTextChars,
            "pw-ext-format/PW_EXT_MAX_IMAGE_CHARS" => PwExtFormat.MaxImageChars,
            "pw-ext-format/PW_EXT_MAX_URL_CHARS" => PwExtFormat.MaxUrlChars,
            "pw-ext-format/PW_EXT_MAX_UPLOAD_BYTES" => PwExtFormat.MaxUploadBytes,
            "pw-ext-format/PW_EXT_MAX_CALL_ARGS_BYTES" => PwExtFormat.MaxCallArgsBytes,
            "pw-ext-format/PW_EXT_MAX_TOOL_NAME_CHARS" => PwExtFormat.MaxToolNameChars,
            "pw-ext-format/PW_EXT_UNMASK_MAX_MINUTES" => PwExtFormat.UnmaskMaxMinutes,
            "pw-ext-format/PW_EXT_UNMASK_DEFAULT_MINUTES" => PwExtFormat.UnmaskDefaultMinutes,
            "pw-ext-format/PW_EXT_MIN_SECRET_CHARS" => PwExtFormat.MinSecretChars,
            "pw-ext-format/PW_EXT_FETCH_MAX_BODY_BYTES" => PwExtFormat.FetchMaxBodyBytes,
            "pw-ext-format/PW_EXT_FETCH_MAX_HEADERS" => PwExtFormat.FetchMaxHeaders,
            "pw-ext-format/PW_EXT_MAX_PATH_CHARS" => PwExtFormat.MaxPathChars,
            "pw-ext-format/PW_EXT_MAX_TOOLS" => PwExtFormat.MaxTools,
            "pw-ext-network/PW_EXT_NETWORK_MAX_ENTRIES" => PwExtNetwork.MaxEntries,
            "pw-ext-network/PW_EXT_NETWORK_DEFAULT_LIMIT" => PwExtNetwork.DefaultLimit,
            "pw-ext-network/PW_EXT_NETWORK_MAX_LIMIT" => PwExtNetwork.MaxLimit,
            "pw-ext-network/PW_EXT_NETWORK_MAX_FILTER_CHARS" => PwExtNetwork.MaxFilterChars,
            "pw-ext-network/PW_EXT_NETWORK_MAX_URL_CHARS" => PwExtNetwork.MaxUrlChars,
            "pw-ext-network/PW_EXT_NETWORK_MAX_HEADERS" => PwExtNetwork.MaxHeaders,
            "pw-ext-network/PW_EXT_NETWORK_MAX_HEADER_VALUE_CHARS" => PwExtNetwork.MaxHeaderValueChars,
            "pw-ext-network/PW_EXT_NETWORK_MAX_BODY_CHARS" => PwExtNetwork.MaxBodyChars,
            "pw-ext-network/PW_EXT_NETWORK_MAX_SHAPE_DEPTH" => PwExtNetwork.MaxShapeDepth,
            "pw-ext-network/PW_EXT_NETWORK_MAX_SHAPE_KEYS" => PwExtNetwork.MaxShapeKeys,
            "pw-ext-network/PW_EXT_NETWORK_MAX_SHAPE_NODES" => PwExtNetwork.MaxShapeNodes,
            "pw-ext-network/PW_EXT_STORAGE_MAX_KEYS" => PwExtNetwork.MaxStorageKeys,
            "webmcp-format/WEBMCP_SCRIPT_MAX_BYTES" => WebMcpFormat.ScriptMaxBytes,
            "webmcp-format/WEBMCP_MAX_SCRIPTS" => WebMcpFormat.MaxScripts,
            "webmcp-format/WEBMCP_MAX_MATCHES" => WebMcpFormat.MaxMatches,
            "webmcp-format/WEBMCP_ORIGIN_MAX_CHARS" => WebMcpFormat.OriginMaxChars,
            "phi-sites/PHI_SITES_MAX" => PhiSites.Max,
            var other => throw new InvalidOperationException($"the runner has no case for {other}"),
        };
        return new Outcome(true, null, Build(w => w.WriteNumberValue(number)));
    }

    private static JsValue Build(Action<System.Text.Json.Utf8JsonWriter> write) => WireFixtures.Build(write);
}

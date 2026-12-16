using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

internal static class ProtoInboxWireRunner
{
    private const string DefaultFramePath = "chat frame";

    public static Outcome Run(WireRow row) =>
        row.Primary switch
        {
            "proto-format/validateProtoCliRequest" => Of(ProtoFormat.ValidateCliRequest(Tree(row))),
            "proto-format/markedUrlForTimeout" => Text(ProtoFormat.MarkedUrlForTimeout(row.Parsed()!.AsString())),
            "proto-format/validateProtoMarkedUrl" => Of(ProtoFormat.ValidateMarkedUrl(Tree(row), row.Path!), Echo),
            "proto-format/validateProtoBrowserData" => Checked(ProtoFormat.ValidateBrowserData(Bytes(row))),
            "proto-format/validateStyleGuide" => Checked(ProtoFormat.ValidateStyleGuide(Bytes(row))),
            "proto-format/validateProtoNotReadyError" => Checked(ProtoFormat.ValidateNotReadyError(Bytes(row))),
            "proto-format/validateVerdict" => Checked(ProtoFormat.ValidateVerdict(Bytes(row))),
            "proto-format/PROTO_WIRE" => Frame(
                row,
                ProtoFormat.ValidateFrame(row.Type!, Bytes(row), row.Path ?? DefaultFramePath),
                check => (check.RequestId, check.Ok)
            ),
            "inbox-format/validateInboxProvider" => Of(InboxFormat.ValidateProvider(Tree(row)), Echo),
            "inbox-format/validateInboxProfileName" => Of(InboxFormat.ValidateProfileName(Tree(row)), Echo),
            "inbox-format/validateInboxProfile" => Of(InboxFormat.ValidateProfile(Tree(row))),
            "inbox-format/validateInboxAuthCache" => Of(InboxFormat.ValidateAuthCache(Tree(row))),
            "inbox-format/validateInboxBrowserRequest" => Of(InboxFormat.ValidateBrowserRequest(Tree(row))),
            "inbox-format/validateInboxBrowserResponse" => Checked(InboxFormat.ValidateBrowserResponse(Bytes(row))),
            "inbox-format/validateInboxCliRequest" => Of(InboxFormat.ValidateCliRequest(Tree(row))),
            "inbox-format/INBOX_WIRE" => Frame(
                row,
                InboxFormat.ValidateFrame(row.Type!, Bytes(row), row.Path ?? DefaultFramePath),
                check => (check.RequestId, check.Ok)
            ),
            "proto-format/PROTO_DEFAULT_TIMEOUT_MS" => Result(w =>
            {
                w.WriteStartObject();
                w.WriteNumber("scrape", ProtoFormat.DefaultScrapeTimeoutMs);
                w.WriteNumber("plant", ProtoFormat.DefaultPlantTimeoutMs);
                w.WriteEndObject();
            }),
            var export => Number(export),
        };

    public static Outcome Chat(WireRow row)
    {
        var frame = row.Json.At("frame");
        return row.Json.Text("validator") switch
        {
            "cli-request:proto" => Of(ProtoFormat.ValidateCliRequest(frame)),
            "cli-request:inbox" => Of(InboxFormat.ValidateCliRequest(frame)),
            var other => throw new InvalidOperationException($"the runner has no validator {other}"),
        };
    }

    private static JsValue? Tree(WireRow row) => row.Absent ? null : row.Parsed();

    private static byte[] Bytes(WireRow row) => ProtoInboxFixtures.InputBytes(row);

    private static JsValue Echo(string value) => WireFixtures.Build(w => w.WriteStringValue(value));

    private static Outcome Of<T>(WireResult<T> result, Func<T, JsValue>? project = null) =>
        result.IsOk ? new Outcome(true, null, project?.Invoke(result.Value)) : new Outcome(false, result.Error);

    private static Outcome Checked(WireResult<Range> result) => result.IsOk ? new Outcome(true, null) : new Outcome(false, result.Error);

    private static Outcome Frame<T>(WireRow row, WireResult<T> result, Func<T, (string RequestId, bool Ok)> project)
    {
        if (!result.IsOk)
            return new Outcome(false, result.Error);
        var (requestId, ok) = project(result.Value);
        return new Outcome(
            true,
            null,
            WireFixtures.Build(w =>
            {
                w.WriteStartObject();
                w.WriteString("requestId", requestId);
                if (row.Type!.EndsWith("-result", StringComparison.Ordinal))
                    w.WriteBoolean("ok", ok);
                w.WriteEndObject();
            })
        );
    }

    private static Outcome Text(string text) => new(true, null, Echo(text));

    private static Outcome Result(Action<System.Text.Json.Utf8JsonWriter> write) => new(true, null, WireFixtures.Build(write));

    private static Outcome Number(string export)
    {
        long number = export switch
        {
            "proto-format/PROTO_MAX_TIMEOUT_MS" => ProtoFormat.MaxTimeoutMs,
            "proto-format/PROTO_MARKER_URL_MAX_LENGTH" => ProtoFormat.MarkerUrlMaxLength,
            "proto-format/PROTO_MARKED_URL_MAX_LENGTH" => ProtoFormat.MarkedUrlMaxLength,
            "proto-format/PROTO_PREVIEW_MAX_CHARS" => ProtoFormat.PreviewMaxChars,
            "proto-format/STYLE_GUIDE_MAX_CONTROLS" => ProtoFormat.StyleGuideMaxControls,
            "inbox-format/INBOX_MAX_PAGE_SIZE" => InboxFormat.MaxPageSize,
            "inbox-format/INBOX_MAX_MESSAGE_IDS" => InboxFormat.MaxMessageIds,
            "inbox-format/INBOX_MAX_CACHE_BYTES" => InboxFormat.MaxCacheBytes,
            "inbox-format/INBOX_MAX_TIMEOUT_MS" => InboxFormat.MaxTimeoutMs,
            "inbox-format/INBOX_DEFAULT_TIMEOUT_MS" => InboxFormat.DefaultTimeoutMs,
            var other => throw new InvalidOperationException($"the runner has no case for {other}"),
        };
        return Result(w => w.WriteNumberValue(number));
    }
}

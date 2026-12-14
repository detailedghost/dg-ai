using Dg.Core.Json;
using Dg.Daemon.Credentials;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

internal readonly record struct Outcome(bool Ok, string? Error, JsValue? Result = null);

internal static class WireRunner
{
    public static Outcome Run(WireRow row)
    {
        var value = row.Absent ? null : row.Parsed();
        var path = row.Path;
        return row.Primary switch
        {
            "assert/requireString" => Of(WireAssert.RequireString(value, path!, Optional(row, "nonEmpty"))),
            "assert/requireRecord" => Of(WireAssert.RequireRecord(value, path!)),
            "assert/requireFiniteNumber" => Of(WireAssert.RequireFiniteNumber(value, path!)),
            "assert/requireOneOf" => Of(
                WireAssert.RequireOneOf(value, path!, [.. row.Json.List("allowed").Select(item => item.AsString())])
            ),
            "assert/requireStringArray" => Of(WireAssert.RequireStringArray(value, path!, Optional(row, "nonEmpty"))),
            "assert/requireStringRecord" => Of(WireAssert.RequireStringRecord(value, path!)),
            "chat-frame/validateChatFrame" => Of(ChatFrame.Validate(value)),
            "chat-format/validateIsoTimestamp" => Of(ChatFormat.ValidateIsoTimestamp(value, path!)),
            "chat-format/validateOverwatchLane" => Of(ChatFormat.ValidateOverwatchLane(value)),
            "chat-format/validateOverwatchLaneUpdate" => Of(ChatFormat.ValidateOverwatchLaneUpdate(value)),
            "chat-format/validateOverwatchMerge" => Of(ChatFormat.ValidateOverwatchMerge(value)),
            "chat-format/validateOverwatchAction" => Of(ChatFormat.ValidateOverwatchAction(value)),
            "chat-format/validateCommandManifest" => Of(ChatFormat.ValidateCommandManifest(value)),
            "chat-format/validateSessionBootstrap" => Of(ChatFormat.ValidateSessionBootstrap(value)),
            "chat-format/validateSessionAdopt" => Of(ChatFormat.ValidateSessionAdopt(value)),
            "chat-format/validateLinkFrame" => Of(
                ChatFormat.ValidateLinkFrame(value),
                type => WireFixtures.Build(w =>
                {
                    w.WriteStartObject();
                    w.WriteString("type", type);
                    w.WriteEndObject();
                })
            ),
            "chat-format/isLinkFrame" => Flag(ChatFormat.IsLinkFrame(value)),
            "proto-format/validateProtoIdentifier" => Of(
                path is null ? ChatFormat.ValidateProtoIdentifier(value) : ChatFormat.ValidateProtoIdentifier(value, path)
            ),
            "credentials-format/CREDENTIAL_NAME_PATTERN" => Flag(PwExtCredentialFormat.IsCredentialName(value!.AsString())),
            "credentials-format/CREDENTIAL_GRANT_PREFIX_PATTERN" => Flag(CredentialsFormat.IsGrantPrefix(value!.AsString())),
            "credentials-format/APPROVAL_MAC" => Flag(CredentialsFormat.IsMac(value!.AsString())),
            "credentials-format/APPROVAL_KEY" => Flag(ApprovalSigner.IsKey(value!.AsString())),
            "credentials-format/isInjectionEnvName" => Flag(CredentialsFormat.IsInjectionEnvName(value!.AsString())),
            "credentials-format/isReservedCredentialPrefix" => Flag(CredentialsFormat.IsReservedPrefix(value!.AsString())),
            "credentials-format/credentialNameInPrefix" => Flag(
                CredentialsFormat.NameInPrefix(value!.Text("name"), value!.Text("prefix"))
            ),
            "credentials-format/fillSitesOf" => Sites(CredentialsFormat.FillSitesOf(value!)),
            "credentials-format/validateCredentialName" => Of(
                CredentialsFormat.ValidateName(value),
                name => WireFixtures.Build(w => w.WriteStringValue(name))
            ),
            "credentials-format/validateCredentialGrantPrefix" => Of(
                CredentialsFormat.ValidateGrantPrefix(value),
                prefix => WireFixtures.Build(w => w.WriteStringValue(prefix))
            ),
            "credentials-format/validateCredentialMeta" => Of(PwExtCredentialFormat.ValidateCredentialMeta(value)),
            "credentials-format/validateCredentialValue" => Of(PwExtCredentialFormat.ValidateCredentialValue(value)),
            "credentials-format/validateCredentialsCliRequest" => Of(CredentialsFormat.ValidateCliRequest(value)),
            "pw-ext-credential-format/PW_EXT_CREDENTIAL_NAME" => Flag(PwExtCredentialFormat.IsName(value!.AsString())),
            "pw-ext-credential-format/PW_EXT_CREDENTIAL_SITE" => Flag(PwExtCredentialFormat.IsSite(value!.AsString())),
            "pw-ext-credential-format/pwExtCredentialName" => Of(
                PwExtCredentialFormat.CredentialName(value!.Text("site"), value!.Text("name")),
                name => WireFixtures.Build(w => w.WriteStringValue(name))
            ),
            "pw-ext-credential-format/parsePwExtCredentialRef" => Of(
                PwExtCredentialFormat.ParseRef(value!.AsString()),
                parsed => WireFixtures.Build(w =>
                {
                    w.WriteStartObject();
                    w.WriteString("site", parsed.Site);
                    w.WriteString("name", parsed.Name);
                    w.WriteEndObject();
                })
            ),
            "pw-ext-credential-format/validatePwExtCredentialStore" => Of(PwExtCredentialFormat.ValidateStore(value!, path!)),
            "pw-ext-credential-format/validatePwExtCredentialStored" => Of(PwExtCredentialFormat.ValidateStored(value!, path!)),
            "pw-ext-credential-format/validatePwExtCredentialRead" => Of(PwExtCredentialFormat.ValidateRead(value!, path!)),
            "pw-ext-credential-format/validatePwExtCredentialValue" => Of(PwExtCredentialFormat.ValidateValue(value!, path!)),
            "session-connect/validateAttachRequest" => Of(
                SessionConnect.ValidateAttachRequest(value),
                request => WireFixtures.Build(w =>
                {
                    w.WriteStartObject();
                    w.WriteString("intent", request.Intent);
                    if (request.SessionId is not null)
                        w.WriteString("sessionId", request.SessionId);
                    w.WriteEndObject();
                })
            ),
            "session-connect/decideLocalAttach" => Decide(value!),
            var other => throw new InvalidOperationException($"the runner has no case for {other}"),
        };
    }

    private static bool Optional(WireRow row, string name) =>
        row.Json.TryGetProperty(name, out var flag) && flag is { Kind: JsKind.Boolean } && flag.AsBoolean();

    private static Outcome Of<T>(WireResult<T> result, Func<T, JsValue>? project = null) =>
        result.IsOk ? new Outcome(true, null, project?.Invoke(result.Value)) : new Outcome(false, result.Error, null);

    private static Outcome Flag(bool accepted) =>
        new(accepted, null, WireFixtures.Build(w => w.WriteBooleanValue(accepted)));

    private static Outcome Sites(IReadOnlyList<string> sites) =>
        new(
            sites.Count > 0,
            null,
            WireFixtures.Build(w =>
            {
                w.WriteStartArray();
                foreach (var site in sites)
                    w.WriteStringValue(site);
                w.WriteEndArray();
            })
        );

    private static Outcome Decide(JsValue input)
    {
        var registry = input
            .List("registry")
            .Select(item => new LocalAttachCandidate(
                item.Text("sessionId"),
                item.Text("role"),
                item.TextOrNull("presence"),
                item.Text("state")
            ))
            .ToList();
        var decision = SessionConnect.DecideLocalAttach(input.TextOrNull("sessionId"), input.TextOrNull("callerSessionId"), registry);
        var result = WireFixtures.Build(w =>
        {
            w.WriteStartObject();
            w.WriteString("action", decision.Action);
            if (decision.Action == "reject")
            {
                w.WriteNumber("status", decision.Status);
                w.WriteString("message", decision.Message);
            }
            else
            {
                w.WriteStartArray("sessionIds");
                foreach (var id in decision.SessionIds)
                    w.WriteStringValue(id);
                w.WriteEndArray();
            }
            w.WriteEndObject();
        });
        return new Outcome(decision.Action == "return", null, result);
    }
}

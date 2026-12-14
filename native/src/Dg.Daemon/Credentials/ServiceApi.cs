using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Credentials;

/// <summary>POST /service-api/v1/credentials: get and list below the grant prefix, with the Bun checks in order.</summary>
internal static class ServiceApi
{
    public const long BodyCap = 64 * 1024;

    private static readonly string[] KnownBodyKeys = ["type", "requestId", "protocolVersion", "name", "value", "meta", "prefix", "grant", "job"];

    public static ReduceResult Head(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts)
    {
        var turn = new CredentialsTurn(state, facts);
        if (head.Method != "POST")
            turn.Respond(requestId, CredentialsReplies.Text(404, "not found"));
        else if (HostGuard.IsBrowserOrigin(head.Header("Origin")))
            turn.Respond(requestId, CredentialsReplies.Text(400, "refused: the service API rejects a browser Origin"));
        else if (
            head.Header(CliWire.GrantPrefixHeader) is not { } prefix
            || head.Header(CliWire.GrantTokenHeader) is not { } token
            || head.Header(CliWire.SessionIdHeader) is not null
        )
            turn.Respond(requestId, CredentialsReplies.Refuse(CredentialsReplies.NotAllowed, 401));
        else
            turn.Ask(
                ticket => new ServiceWait(ticket, requestId, ServiceStep.Verify, prefix) { Head = head },
                ticket => new VerifyGrant(prefix, new Secret(token), facts.Now) { Ticket = ticket }
            );
        return turn.Done();
    }

    public static void Resume(CredentialsTurn turn, ServiceWait wait, ICredentialsResult? result)
    {
        var id = wait.RequestId;
        switch (result)
        {
            case GrantVerified { Valid: false }:
                turn.Respond(id, CredentialsReplies.Refuse(CredentialsReplies.NotAllowed, 401));
                break;
            case GrantVerified when !IsJsonContentType(wait.Head!.Header("Content-Type")):
                turn.Respond(id, CredentialsReplies.Text(415, "Content-Type must be application/json"));
                break;
            case GrantVerified:
                turn.State = turn.State with { Http = turn.State.Http.With(new PendingRequest(id, nameof(RouteId.ServiceApi), BodyCap, wait.Head!)) };
                turn.Effects.Add(new ReadBody(id, BodyCap));
                break;
            case CredentialsListed listed:
                turn.Respond(
                    id,
                    CredentialsReplies.Json(
                        200,
                        new ServiceApiOk<CredentialSummaryBody[]> { Value = CredentialsReplies.Summaries(listed.Entries, wait.Prefix) },
                        HttpJsonContext.Default.ServiceApiOkCredentialSummaryBodyArray
                    )
                );
                break;
            case CredentialRead read:
                turn.Respond(
                    id,
                    CredentialsReplies.Json(
                        200,
                        new ServiceApiOk<CredentialRecordBody> { Value = CredentialsReplies.Record(read.Record)! },
                        HttpJsonContext.Default.ServiceApiOkCredentialRecordBody
                    )
                );
                break;
            default:
                turn.Respond(id, CredentialsReplies.Refuse(CredentialsReplies.StorageFailed, 500));
                break;
        }
    }

    public static ReduceResult Body(DaemonState open, PendingRequest pending, HttpBodyRead read, MessageFacts facts)
    {
        var turn = new CredentialsTurn(open, facts);
        var id = pending.RequestId;
        if (read.TooLarge || read.Body.Length > pending.Cap)
        {
            turn.Respond(id, CredentialsReplies.Refuse("request body is too large", 413));
            return turn.Done();
        }
        if (!JsJson.TryParse(read.Body.Span, out var body) || body is not { Kind: JsKind.Object })
        {
            turn.Respond(id, CredentialsReplies.Refuse("request body must be a JSON object", 400));
            return turn.Done();
        }
        if (!body.TryGetProperty("operation", out var operation) || operation is not { Kind: JsKind.String })
        {
            turn.Respond(id, CredentialsReplies.Refuse("\"operation\" must be a string", 400));
            return turn.Done();
        }
        var op = operation.AsString();
        if (op is not ("get" or "list" or "refresh"))
        {
            turn.Respond(id, CredentialsReplies.Refuse(CredentialsReplies.NotAllowed, 403));
            return turn.Done();
        }
        foreach (var property in body.Properties)
        {
            if (property.Key == "operation" || (op != "list" && property.Key == "name") || (op == "refresh" && property.Key == "job"))
                continue;
            if (op == "refresh")
                turn.Effects.Add(ServiceRefresh.Note(ForLog(body, "job"), ForLog(body, "name"), "400"));
            turn.Respond(id, CredentialsReplies.Refuse($"request body key \"{(IsKnown(property.Key) ? property.Key : "other")}\" is not supported", 400));
            return turn.Done();
        }
        var prefix = pending.Head.Header(CliWire.GrantPrefixHeader) ?? "";
        if (op == "refresh")
            return Refresh(turn, id, prefix, body);
        if (op == "list")
        {
            turn.Ask(ticket => new ServiceWait(ticket, id, ServiceStep.Read, prefix), ticket => new ListCredentials { Ticket = ticket });
            return turn.Done();
        }
        if (!body.TryGetProperty("name", out var nameValue) || nameValue is not { Kind: JsKind.String })
            turn.Respond(id, CredentialsReplies.Refuse("\"name\" must be a string", 400));
        else if (!CredentialsFormat.NameInPrefix(nameValue.AsString(), prefix))
            turn.Respond(id, CredentialsReplies.Refuse(CredentialsReplies.NotAllowed, 403));
        else if (CredentialsFormat.ValidateName(nameValue.AsString()) is { IsOk: false } invalid)
            turn.Respond(id, CredentialsReplies.Refuse(invalid.Error!, 400));
        else if (CredentialsReducer.ScopedGetRefusal(nameValue.AsString(), prefix) is { } refusal)
            turn.Respond(id, CredentialsReplies.Refuse(refusal, 200));
        else
        {
            var name = nameValue.AsString();
            turn.Ask(ticket => new ServiceWait(ticket, id, ServiceStep.Read, prefix), ticket => new GetCredential(name) { Ticket = ticket });
        }
        return turn.Done();
    }

    private static ReduceResult Refresh(CredentialsTurn turn, long id, string prefix, JsValue body)
    {
        if (!body.TryGetProperty("name", out var name) || name is not { Kind: JsKind.String })
        {
            turn.Effects.Add(ServiceRefresh.Note(ForLog(body, "job"), "?", "400"));
            turn.Respond(id, CredentialsReplies.Refuse("\"name\" must be a string", 400));
        }
        else if (!body.TryGetProperty("job", out var job) || job is not { Kind: JsKind.String })
        {
            turn.Effects.Add(ServiceRefresh.Note("?", name.AsString(), "400"));
            turn.Respond(id, CredentialsReplies.Refuse("\"job\" must be a string", 400));
        }
        else
            turn.Effects.Add(new Raise(new Jobs.ServiceRefreshRequested(id, prefix, name.AsString(), job.AsString())));
        return turn.Done();
    }

    private static string ForLog(JsValue body, string key) =>
        body.TryGetProperty(key, out var value) && value is { Kind: JsKind.String } ? value.AsString() : "?";

    private static bool IsKnown(string key)
    {
        foreach (var known in KnownBodyKeys)
        {
            if (known == key)
                return true;
        }
        return false;
    }

    private static bool IsJsonContentType(string? contentType)
    {
        var text = contentType ?? "";
        var semicolon = text.IndexOf(';', StringComparison.Ordinal);
        return CredentialsFormat.JsLowerCase(JsWhiteSpace.Trim(semicolon < 0 ? text : text[..semicolon])) == "application/json";
    }
}

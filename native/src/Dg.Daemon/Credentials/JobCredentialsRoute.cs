using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.Jobs;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Credentials;

/// <summary>POST /jobs/&lt;job&gt;/credentials of server/job-credentials.ts; no operation returns a value.</summary>
internal static class JobCredentialsRoute
{
    public const long BodyCap = 128 * 1024;
    private const string Suffix = "/credentials";

    private static readonly string[] Operations = ["status", "set", "delete", "ensure-grant", "rotate-grant"];

    public static bool Matches(string path, out string segment)
    {
        segment = "";
        if (
            path.Length <= JobRoutes.JobsPath.Length + 1 + Suffix.Length
            || !path.StartsWith(JobRoutes.JobsPath + "/", StringComparison.Ordinal)
            || !path.EndsWith(Suffix, StringComparison.Ordinal)
        )
            return false;
        var middle = path[(JobRoutes.JobsPath.Length + 1)..^Suffix.Length];
        if (middle.Length == 0 || middle.Contains('/', StringComparison.Ordinal))
            return false;
        segment = middle;
        return true;
    }

    public static ReduceResult Head(DaemonState state, long requestId, DaemonRequest head, string segment, MessageFacts facts)
    {
        var turn = new CredentialsTurn(state, facts);
        if (JsUri.DecodeComponent(segment) is not { } job)
            turn.Respond(requestId, CredentialsReplies.Refuse("malformed job name", 400));
        else if (head.Header("Origin") is not null)
            turn.Respond(requestId, CredentialsReplies.Refuse("refused: the job credential route rejects an Origin header", 400));
        else if (!Guards.HasOwnerCredential(head, facts))
            turn.Respond(requestId, CredentialsReplies.Refuse("refused", 401));
        else if (head.Method != "POST")
            turn.Respond(requestId, CredentialsReplies.Refuse("not found", 404));
        else if (facts.JobsConfigUnreadable)
        {
            turn.Effects.Add(new WriteLog(DaemonLogLevel.Error, "job credential request could not read the jobs table: Error"));
            turn.Respond(requestId, CredentialsReplies.Refuse(CredentialsReplies.JobsTableUnreadable, 500));
        }
        else if (PrefixOf(state, job, facts) is { Refusal: { } refusal })
            turn.Respond(requestId, refusal);
        else if (!IsJson(head.Header("Content-Type")))
            turn.Respond(requestId, CredentialsReplies.Refuse("Content-Type must be application/json", 415));
        else
        {
            var prefix = PrefixOf(state, job, facts).Prefix!;
            turn.State = turn.State with
            {
                Http = turn.State.Http.With(new PendingRequest(requestId, nameof(RouteId.JobCredentials), BodyCap, head) { CredentialPrefix = prefix }),
            };
            turn.Effects.Add(new ReadBody(requestId, BodyCap));
        }
        return turn.Done();
    }

    private static (string? Prefix, DaemonResponse? Refusal) PrefixOf(DaemonState state, string job, MessageFacts facts)
    {
        var parsed = facts.JobsConfig is { } config ? JobTable.Find(JobConfig.ParseJobs(config, facts.Now, state.Jobs.Zone), job) : null;
        return parsed switch
        {
            null => (null, CredentialsReplies.Refuse($"no job named \"{job}\"", 404)),
            RejectedJob rejected => (null, CredentialsReplies.Refuse($"job \"{job}\" is not valid: {rejected.Error}", 409)),
            AParsedJob { Entry.Grant: null } => (null, CredentialsReplies.Refuse($"job \"{job}\" has no credential prefix", 409)),
            AParsedJob { Entry.Grant: { } grant } when CredentialsFormat.IsReservedPrefix(grant) => (null, CredentialsReplies.Refuse(CredentialsReplies.NotAllowed, 403)),
            AParsedJob { Entry.Grant: { } grant } => (grant, null),
            _ => (null, CredentialsReplies.Refuse(CredentialsReplies.StorageFailed, 500)),
        };
    }

    internal static bool IsJson(string? contentType)
    {
        var text = contentType ?? "";
        var semicolon = text.IndexOf(';', StringComparison.Ordinal);
        return CredentialsFormat.JsLowerCase(JsWhiteSpace.Trim(semicolon < 0 ? text : text[..semicolon])) == "application/json";
    }

    public static ReduceResult Body(DaemonState open, PendingRequest pending, HttpBodyRead read, MessageFacts facts)
    {
        var id = pending.RequestId;
        var prefix = pending.CredentialPrefix ?? "";
        var turn = new CredentialsTurn(open, facts);
        if (read.TooLarge || read.Body.Length > pending.Cap)
            turn.Respond(id, CredentialsReplies.Refuse("request body is too large", 413));
        else if (!JsJson.TryParse(read.Body.Span, out var body) || body is not { Kind: JsKind.Object })
            turn.Respond(id, CredentialsReplies.Refuse("request body must be a JSON object", 400));
        else
            Dispatch(turn, id, prefix, body);
        return turn.Done();
    }

    private static void Dispatch(CredentialsTurn turn, long id, string prefix, JsValue body)
    {
        var operation = Text(body, "operation");
        if (operation == "get")
        {
            turn.Respond(id, CredentialsReplies.Refuse(CredentialsReplies.NotAllowed, 403));
            return;
        }
        if (operation is null || Array.IndexOf(Operations, operation) < 0)
        {
            turn.Respond(id, CredentialsReplies.Refuse("\"operation\" must be one of " + string.Join(", ", Operations), 400));
            return;
        }
        string[] allowed = operation switch
        {
            "set" => ["operation", "name", "value", "meta"],
            "delete" => ["operation", "name"],
            _ => ["operation"],
        };
        foreach (var property in body.Properties)
        {
            if (Array.IndexOf(allowed, property.Key) < 0)
            {
                turn.Respond(id, CredentialsReplies.Refuse("request body has a key that this operation does not take", 400));
                return;
            }
        }
        string? name = null;
        if (Array.IndexOf(allowed, "name") >= 0)
        {
            if (!body.TryGetProperty("name", out var nameValue) || nameValue is not { Kind: JsKind.String })
            {
                turn.Respond(id, CredentialsReplies.Refuse("\"name\" must be a string", 400));
                return;
            }
            name = nameValue.AsString();
            if (!CredentialsFormat.NameInPrefix(name, prefix))
            {
                turn.Respond(id, CredentialsReplies.Refuse(CredentialsReplies.NotAllowed, 403));
                return;
            }
        }
        Run(turn, id, operation, prefix, body, name);
    }

    private static void Run(CredentialsTurn turn, long id, string operation, string prefix, JsValue body, string? name)
    {
        switch (operation)
        {
            case "status":
            case "ensure-grant":
                turn.Ask(ticket => new JobCredentialsWait(ticket, id, operation, prefix), ticket => new InspectGrantFile(prefix) { Ticket = ticket });
                return;
            case "rotate-grant":
                turn.Ask(ticket => new JobCredentialsWait(ticket, id, operation, prefix), ticket => new CreateGrant(prefix, turn.Facts.Now) { Ticket = ticket });
                return;
            case "delete":
                if (Validated(turn, id, CredentialsFormat.ValidateName(name!)) is { } deleted)
                    turn.Ask(ticket => new JobCredentialsWait(ticket, id, operation, prefix), ticket => new DeleteCredential(deleted) { Ticket = ticket });
                return;
            default:
                if (Validated(turn, id, CredentialsFormat.ValidateName(name!)) is not { } canonical)
                    return;
                body.TryGetProperty("value", out var value);
                if (value is not { Kind: JsKind.String } || !CredentialsFormat.IsValue(value.AsString()))
                {
                    turn.Respond(id, CredentialsReplies.Refuse($"credential value must be a non-empty string of at most {CredentialsFormat.MaxValueBytes} bytes", 400));
                    return;
                }
                JsValue meta = JsJson.Parse("{}"u8);
                if (body.TryGetProperty("meta", out var rawMeta))
                {
                    var checkedMeta = PwExtCredentialFormat.ValidateCredentialMeta(rawMeta);
                    if (!checkedMeta.IsOk)
                    {
                        turn.Respond(id, CredentialsReplies.Refuse(checkedMeta.Error!, 400));
                        return;
                    }
                    meta = checkedMeta.Value;
                }
                var secret = new Secret(value.AsString());
                turn.Effects.Add(new NoteSecret(secret));
                turn.Ask(ticket => new JobCredentialsWait(ticket, id, operation, prefix), ticket => new SetCredential(canonical, secret, meta, turn.Facts.Now) { Ticket = ticket });
                return;
        }
    }

    private static string? Validated(CredentialsTurn turn, long id, WireResult<string> name)
    {
        if (name.IsOk)
            return name.Value;
        turn.Respond(id, CredentialsReplies.Refuse(name.Error!, 400));
        return null;
    }

    private static string? Text(JsValue body, string key) =>
        body.TryGetProperty(key, out var value) && value is { Kind: JsKind.String } ? value.AsString() : null;

    public static void Resume(CredentialsTurn turn, JobCredentialsWait wait, ICredentialsResult? result)
    {
        var id = wait.RequestId;
        var json = HttpJsonContext.Default;
        switch (result)
        {
            case GrantFileInspected inspected when wait.Operation == "status":
                var grant = inspected.Valid ? "ok" : !inspected.Row && !inspected.TokenPresent ? "missing" : "stale";
                turn.Ask(ticket => wait with { Ticket = ticket, Operation = $"status:{grant}" }, ticket => new ListCredentials { Ticket = ticket });
                break;
            case CredentialsListed listed when wait.Operation.StartsWith("status:", StringComparison.Ordinal):
                turn.Respond(
                    id,
                    CredentialsReplies.Json(
                        200,
                        new JobCredentialsStatusBody(wait.Prefix, wait.Operation["status:".Length..], CredentialsReplies.Summaries(listed.Entries, wait.Prefix)),
                        json.JobCredentialsStatusBody
                    )
                );
                break;
            case GrantFileInspected { Valid: true }:
                turn.Respond(
                    id,
                    CredentialsReplies.Json(200, new JobGrantPathBody { Created = false, Path = GrantTokenFile.PathOf(GrantsDirOf(turn), wait.Prefix) }, json.JobGrantPathBody)
                );
                break;
            case GrantFileInspected:
                turn.Ask(ticket => wait with { Ticket = ticket }, ticket => new CreateGrant(wait.Prefix, turn.Facts.Now) { Ticket = ticket });
                break;
            case GrantCreated created:
                turn.Ask(ticket => wait with { Ticket = ticket }, ticket => new WriteGrantToken(created.Prefix, created.Token) { Ticket = ticket });
                break;
            case GrantTokenWritten written:
                turn.Respond(
                    id,
                    CredentialsReplies.Json(
                        200,
                        new JobGrantPathBody { Created = wait.Operation == "ensure-grant" ? true : null, Path = written.Path },
                        json.JobGrantPathBody
                    )
                );
                break;
            case CredentialsAcked:
                turn.Respond(id, CredentialsReplies.Json(200, new JobCredentialsOkBody(), json.JobCredentialsOkBody));
                break;
            case CredentialDeleted deleted:
                turn.Respond(id, CredentialsReplies.Json(200, new JobCredentialsDeletedBody(deleted.Existed), json.JobCredentialsDeletedBody));
                break;
            default:
                turn.Respond(id, CredentialsReplies.Refuse(CredentialsReplies.StorageFailed, 500));
                break;
        }
    }

    private static string GrantsDirOf(CredentialsTurn turn) => turn.State.Jobs.GrantsDir;
}

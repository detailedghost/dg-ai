using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Http;
using Dg.Daemon.Jobs;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Credentials;

/// <summary>The refresh operation of server/service-api.ts and jobs/credential-refresh.ts.</summary>
internal static class ServiceRefresh
{
    private const string Provider = "aws-secretsmanager";
    private const string CreatedBy = "service api refresh";
    private const int MaxLine = 200;

    public static bool Handles(IDaemonMessage message) =>
        message is ServiceRefreshRequested or RefreshSourceResolved or RefreshFetched or EffectFailed { Effect: ResolveRefreshSource or FetchRefreshSecret };

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message switch
        {
            ServiceRefreshRequested requested => Requested(state, requested, facts),
            RefreshSourceResolved resolved => Resolved(state, resolved, facts),
            RefreshFetched fetched => Fetched(state, fetched, facts),
            EffectFailed { Effect: ResolveRefreshSource resolve } => Broken(state, resolve.RequestId, resolve.Job.Name, resolve.Name),
            EffectFailed { Effect: FetchRefreshSecret fetch } => Broken(
                state with { Jobs = state.Jobs with { Limiter = state.Jobs.Limiter.Release(fetch.Name) } },
                fetch.RequestId,
                fetch.Job.Name,
                fetch.Name
            ),
            _ => throw new InvalidOperationException($"unhandled message {message.GetType().Name}"),
        };

    public static WriteLog Note(string job, string name, string result) =>
        new(DaemonLogLevel.Info, $"service API refresh: job={LogName(job)} credential={LogName(name)} result={result}");

    private static string LogName(string value)
    {
        var clean = Sanitize.Apply(value);
        return clean.Length > 100 ? clean[..100] : clean;
    }

    private static ReduceResult Refuse(DaemonState state, ServiceRefreshRequested requested, string error, int status, string result) =>
        new(state, [Note(requested.Job, requested.Name, result), new Respond(requested.RequestId, CredentialsReplies.Refuse(error, status))]);

    private static ReduceResult Broken(DaemonState state, long requestId, string job, string name) =>
        new(
            state,
            [
                new WriteLog(DaemonLogLevel.Error, "service API refresh failed: Error"),
                Note(job, name, "500"),
                new Respond(requestId, CredentialsReplies.Refuse(CredentialsReplies.StorageFailed, 500)),
            ]
        );

    private static ReduceResult Requested(DaemonState state, ServiceRefreshRequested requested, MessageFacts facts)
    {
        var header = CredentialsFormat.ValidateGrantPrefix(requested.Prefix);
        if (!header.IsOk)
            return Refuse(state, requested, header.Error!, 400, "refused");
        var prefix = header.Value;
        if (CredentialsFormat.IsReservedPrefix(prefix) || prefix == CredentialsFormat.SealedPrefix)
            return Refuse(state, requested, CredentialsReplies.NotAllowed, 403, "refused");
        if (!CredentialsFormat.NameInPrefix(requested.Name, prefix) || CredentialsFormat.IsSealed(requested.Name))
            return Refuse(state, requested, CredentialsReplies.NotAllowed, 403, "refused");
        var canonical = CredentialsFormat.ValidateName(requested.Name);
        if (!canonical.IsOk)
            return Refuse(state, requested, canonical.Error!, 400, "refused");
        if (facts.JobsConfigUnreadable)
            return new(
                state,
                [
                    new WriteLog(DaemonLogLevel.Error, "service API refresh could not read the jobs table: Error"),
                    Note(requested.Job, requested.Name, "500"),
                    new Respond(requested.RequestId, CredentialsReplies.Refuse(CredentialsReplies.JobsTableUnreadable, 500)),
                ]
            );
        var parsed = facts.JobsConfig is { } config ? JobTable.Find(JobConfig.ParseJobs(config, facts.Now, state.Jobs.Zone), requested.Job) : null;
        if (parsed is not AParsedJob { Entry: { Grant: { } grant } entry } || CredentialsFormat.JsLowerCase(grant) != prefix)
            return Refuse(state, requested, CredentialsReplies.NotAllowed, 403, "refused");
        var rest = canonical.Value[(grant.Length + 1)..];
        return new(state, [new ResolveRefreshSource(requested.RequestId, entry, canonical.Value, rest)]);
    }

    private static ReduceResult Resolved(DaemonState state, RefreshSourceResolved resolved, MessageFacts facts)
    {
        var id = resolved.RequestId;
        var job = resolved.Job.Name;
        switch (resolved.Kind)
        {
            case RefreshSourceKind.NoSource:
                return Answer(state, job, resolved.Name, 409, $"credential \"{resolved.Name}\" has no source — run dg job setup {job}", id);
            case RefreshSourceKind.EnvFailed:
                return Answer(state, job, resolved.Name, 502, Failed(job, $"the env file of job \"{job}\" cannot be read"), id);
        }
        var claim = state.Jobs.Limiter.Claim(resolved.Name, facts.NowMs);
        var claimed = state with { Jobs = state.Jobs with { Limiter = claim.Limiter } };
        if (claim.RetryAfterSeconds is { } retry)
            return new(
                claimed,
                [
                    Note(job, resolved.Name, "429"),
                    new Respond(
                        id,
                        CredentialsReplies.Json(
                            429,
                            new RefreshErrorBody { Error = $"refresh of {resolved.Name} is limited — try again in {retry} s", RetryAfter = retry },
                            HttpJsonContext.Default.RefreshErrorBody
                        )
                    ),
                ]
            );
        return new(claimed, [new FetchRefreshSecret(id, resolved.Name, resolved.Job, resolved.Source!)]);
    }

    private static ReduceResult Answer(DaemonState state, string job, string name, int status, string error, long requestId) =>
        new(state, [Note(job, name, status.ToString(System.Globalization.CultureInfo.InvariantCulture)), new Respond(requestId, CredentialsReplies.Refuse(error, status))]);

    private static string Failed(string job, string text) => $"{text} — run dg job setup {job} --refresh";

    private static ReduceResult Fetched(DaemonState state, RefreshFetched fetched, MessageFacts facts)
    {
        var released = state with { Jobs = state.Jobs with { Limiter = state.Jobs.Limiter.Release(fetched.Name) } };
        var result = fetched.Result;
        if (!result.Ok)
            return Answer(released, fetched.Job, fetched.Name, 502, Failed(fetched.Job, FailureText(fetched)), fetched.RequestId);
        if (!CredentialsFormat.IsValue(result.Value!.Reveal()))
            return Answer(released, fetched.Job, fetched.Name, 502, Failed(fetched.Job, $"the secret of {fetched.Name} is not a valid credential value"), fetched.RequestId);
        var turn = new CredentialsTurn(released, facts);
        turn.Effects.Add(Note(fetched.Job, fetched.Name, "ok"));
        turn.Ask(ticket => new RefreshWait(ticket, fetched.RequestId, fetched.Name, result.Value) { At = facts.Now }, ticket => new GetCredential(fetched.Name) { Ticket = ticket });
        return turn.Done();
    }

    private static string FailureText(RefreshFetched fetched)
    {
        var name = fetched.Name;
        return fetched.Result.Kind switch
        {
            SecretFetchKind.NotInstalled => $"aws is not on the PATH of job \"{fetched.Job}\"",
            SecretFetchKind.Timeout => $"aws timed out for {name}",
            SecretFetchKind.NoText => $"the secret of {name} has no text value",
            SecretFetchKind.InvalidJson => $"the secret of {name} is not JSON",
            SecretFetchKind.NoKey => $"the secret has no key \"{Sanitize.Apply(fetched.Key ?? "")}\"",
            _ => $"aws failed for {name}: {Cut(Sanitize.Apply(fetched.Result.Detail.Length > 0 ? fetched.Result.Detail : "failed"))}",
        };
    }

    private static string Cut(string text) => text.Length > MaxLine ? text[..MaxLine] : text;

    private static void Put(List<KeyValuePair<string, JsValue>> meta, string key, string value)
    {
        var index = meta.FindIndex(property => property.Key == key);
        if (index >= 0)
            meta[index] = new(key, JsRecords.String(value));
        else
            meta.Add(new(key, JsRecords.String(value)));
    }

    public static void Resume(CredentialsTurn turn, RefreshWait wait, ICredentialsResult? result)
    {
        switch (result)
        {
            case CredentialRead read:
                var meta = new List<KeyValuePair<string, JsValue>>();
                if (read.Record?.Meta is { Kind: JsKind.Object } before)
                    meta.AddRange(before.Properties);
                Put(meta, "provider", Provider);
                Put(meta, "createdBy", CreatedBy);
                turn.Ask(
                    ticket => wait with { Ticket = ticket },
                    ticket => new SetCredential(wait.Name, wait.Value, JsRecords.Object(meta), wait.At) { Ticket = ticket }
                );
                break;
            case CredentialsAcked:
                turn.Respond(
                    wait.RequestId,
                    CredentialsReplies.Json(
                        200,
                        new ServiceApiOk<RefreshedValueBody> { Value = new RefreshedValueBody(wait.Name, DaemonDb.Iso(wait.At)) },
                        HttpJsonContext.Default.ServiceApiOkRefreshedValueBody
                    )
                );
                break;
            default:
                turn.Respond(wait.RequestId, CredentialsReplies.Refuse(CredentialsReplies.StorageFailed, 500));
                break;
        }
    }
}

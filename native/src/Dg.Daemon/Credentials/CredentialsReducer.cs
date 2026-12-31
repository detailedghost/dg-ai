using Dg.Core.Paths;
using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Process;
using Dg.Daemon.Http;
using Dg.Daemon.Runtime;
using Dg.Daemon.Sessions;
using Dg.Daemon.Sockets;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Credentials;

public static class CredentialsReducer
{
    private const long IntentTtlMs = PageCodes.SecretIntentTtlMs;

    public static bool Handles(IDaemonMessage message) =>
        message
            is CredentialsRequested
                or PwExtStoreRequested
                or PwExtReadRequested
                or ICredentialsResult
                or SocketClosed
                or SendCompleted
                or EffectFailed { Effect: ICredentialsEffect }
        || message is EffectFailed { Effect: StartChild start } && start.Key.StartsWith(ExecKeyPrefix, StringComparison.Ordinal)
        || message is ChildOutput output && output.Key.StartsWith(ExecKeyPrefix, StringComparison.Ordinal)
        || message is ChildWaited waited && waited.Key.StartsWith(ExecKeyPrefix, StringComparison.Ordinal)
        || message is ChildExited exited && exited.Key.StartsWith(ExecKeyPrefix, StringComparison.Ordinal);

    public const string ExecKeyPrefix = "credentials-exec:";

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message switch
        {
            CredentialsRequested requested => Requested(state, requested, facts),
            PwExtStoreRequested store => PwExtStore(state, store, facts),
            PwExtReadRequested read => PwExtRead(state, read, facts),
            ICredentialsResult result => Resume(state, result.Ticket, result, facts),
            EffectFailed { Effect: ICredentialsEffect failed } => Resume(state, failed.Ticket, null, facts),
            EffectFailed { Effect: StartChild start } => StartFailed(state, start.Key),
            ChildOutput output => Output(state, output),
            ChildWaited => new ReduceResult(state, []),
            ChildExited exited => Exited(state, exited),
            SocketClosed closed => Closed(state, closed),
            SendCompleted completed => Completed(state, completed),
            _ => throw new InvalidOperationException($"unhandled message {message.GetType().Name}"),
        };

    private static ReduceResult Requested(DaemonState state, CredentialsRequested requested, MessageFacts facts)
    {
        if (state.Sockets.Get(requested.SocketId) is not { } socket)
            return new ReduceResult(state, []);
        var turn = new CredentialsTurn(state, facts);
        var request = requested.Request;
        if (request.Grant is { } grant)
        {
            turn.Ask(
                ticket => new FrameWait(ticket, socket.SocketId, request, FrameStep.GrantCheck),
                ticket => new VerifyGrant(grant.Prefix, grant.Token, facts.Now) { Ticket = ticket }
            );
            return turn.Done();
        }
        var sessionId = socket.Capabilities.Count > 0 ? socket.Capabilities[0].SessionId : null;
        if (sessionId is null || socket.LocalPage)
            turn.Fail(socket.SocketId, request.RequestId, CredentialsReplies.NotAllowed);
        else if (Fanout.IsExtensionPeer(socket, facts.PinnedOrigin))
            Dispatch(turn, socket, request, CredentialsReplies.ExtensionPrefix);
        else if (socket.Kind == SocketKind.Cli && state.Sessions.Get(sessionId) is { State: SessionState.Active })
            Dispatch(turn, socket, request, null);
        else
            turn.Fail(socket.SocketId, request.RequestId, CredentialsReplies.NotAllowed);
        return turn.Done();
    }

    private static ReduceResult PwExtStore(DaemonState state, PwExtStoreRequested store, MessageFacts facts)
    {
        var turn = new CredentialsTurn(state, facts);
        var name = PwExtCredentialFormat.CredentialName(store.Site, store.Name);
        if (!name.IsOk)
        {
            turn.Effects.Add(new SendFrame(store.SocketId, PwExtReplies.StoreFailed(store.SessionId, store.RequestId)));
            return turn.Done();
        }
        turn.Ask(
            ticket => new PwExtWait(ticket, store.SocketId, store.SessionId, store.RequestId, store.Site, name.Value, false, true),
            ticket => new SetCredential(name.Value, store.Value, store.Meta, facts.Now) { Ticket = ticket }
        );
        return turn.Done();
    }

    private static ReduceResult PwExtRead(DaemonState state, PwExtReadRequested read, MessageFacts facts)
    {
        var turn = new CredentialsTurn(state, facts);
        turn.Ask(
            ticket => new PwExtWait(ticket, read.SocketId, read.SessionId, read.RequestId, read.Site, read.Name, read.Check, false),
            ticket => new GetCredential(read.Name) { Ticket = ticket }
        );
        return turn.Done();
    }

    private static void PwExtResult(CredentialsTurn turn, PwExtWait wait, ICredentialsResult? result)
    {
        var frame = result switch
        {
            CredentialsAcked when wait.Store => PwExtReplies.Stored(wait.SessionId, wait.RequestId, wait.Name),
            CredentialRead read when !wait.Store => PwExtReplies.Value(wait, read.Record),
            _ when wait.Store => PwExtReplies.StoreFailed(wait.SessionId, wait.RequestId),
            _ => PwExtReplies.ReadFailed(wait.SessionId, wait.RequestId, CredentialsReplies.StorageFailed),
        };
        turn.Effects.Add(new SendFrame(wait.SocketId, frame));
    }

    private static void Dispatch(CredentialsTurn turn, ConnectionRecord socket, CredentialsCliRequest request, string? prefix)
    {
        if (request.Operation == "exec")
        {
            if (prefix is null && socket.Kind == SocketKind.Cli)
                StartExec(turn, socket.SocketId, request);
            else
                turn.Fail(socket.SocketId, request.RequestId, CredentialsReplies.NotAllowed);
            return;
        }
        if (prefix is not null)
            PrefixRead(turn, socket.SocketId, request, prefix);
        else
            SessionOperation(turn, socket.SocketId, request);
    }

    private static void PrefixRead(CredentialsTurn turn, long socketId, CredentialsCliRequest request, string prefix)
    {
        var id = request.RequestId;
        if (request.Operation == "list")
        {
            turn.Ask(
                ticket => new FrameWait(ticket, socketId, request, FrameStep.Operate) { Prefix = prefix },
                ticket => new ListCredentials { Ticket = ticket }
            );
            return;
        }
        if (request is not { Operation: "get", Name: { } name })
        {
            turn.Fail(socketId, id, CredentialsReplies.NotAllowed);
            return;
        }
        if (ScopedGetRefusal(name, prefix) is { } refusal)
        {
            turn.Fail(socketId, id, refusal);
            return;
        }
        turn.Ask(
            ticket => new FrameWait(ticket, socketId, request, FrameStep.Operate) { Prefix = prefix },
            ticket => new GetCredential(name) { Ticket = ticket }
        );
    }

    internal static string? ScopedGetRefusal(string name, string prefix)
    {
        if (CredentialsFormat.IsSealed(name))
            return CredentialsReplies.SealedGet;
        if (CredentialsFormat.IsApprovalKey(name))
            return CredentialsReplies.ApprovalKeyRefused;
        return CredentialsFormat.NameInPrefix(name, prefix) ? null : CredentialsReplies.NotAllowed;
    }

    private static void SessionOperation(CredentialsTurn turn, long socketId, CredentialsCliRequest request)
    {
        var id = request.RequestId;
        var now = turn.Facts.Now;
        void Ask(Func<long, ICredentialsEffect> effect) => turn.Ask(ticket => new FrameWait(ticket, socketId, request, FrameStep.Operate), effect);
        switch (request.Operation)
        {
            case "set" when CredentialsFormat.IsApprovalKey(request.Name):
            case "intake" when CredentialsFormat.IsApprovalKey(request.Name):
                turn.Fail(socketId, id, CredentialsReplies.ApprovalKeyRefused);
                break;
            case "set":
                Ask(ticket => new SetCredential(request.Name!, request.Value!, request.Meta!, now) { Ticket = ticket });
                break;
            case "get" when CredentialsFormat.IsSealed(request.Name):
                turn.Fail(socketId, id, CredentialsReplies.SealedGet);
                break;
            case "get" when CredentialsFormat.IsApprovalKey(request.Name):
                turn.Fail(socketId, id, CredentialsReplies.ApprovalKeyRefused);
                break;
            case "get":
                Ask(ticket => new GetCredential(request.Name!) { Ticket = ticket });
                break;
            case "list":
                Ask(ticket => new ListCredentials { Ticket = ticket });
                break;
            case "delete":
                Ask(ticket => new DeleteCredential(request.Name!) { Ticket = ticket });
                break;
            case "grant":
                Ask(ticket => new CreateGrant(request.Prefix!, now) { Ticket = ticket });
                break;
            case "revoke":
                Ask(ticket => new RemoveGrantToken(request.Prefix!) { Ticket = ticket });
                break;
            case "grant-list":
                Ask(ticket => new ListGrants { Ticket = ticket });
                break;
            case "approval-sign":
                Ask(ticket => new SignApproval(request.Purpose!, request.Fields!, now) { Ticket = ticket });
                break;
            case "approval-verify":
                Ask(ticket => new VerifyApproval(request.Purpose!, request.Fields!, request.Mac!) { Ticket = ticket });
                break;
            case "intake":
                Intake(turn, socketId, request);
                break;
            default:
                turn.Fail(socketId, id, CredentialsReplies.StorageFailed);
                break;
        }
    }

    private static void Intake(CredentialsTurn turn, long socketId, CredentialsCliRequest request)
    {
        var random = turn.Facts.Random ?? throw new InvalidOperationException("the message carries no random block");
        var code = SessionIds.CodeFrom(random.CodeBytes.Span);
        var now = turn.Facts.Now;
        var credentials = turn.State.Credentials;
        turn.State = turn.State with
        {
            Credentials = credentials with { Intents = credentials.Intents.Mint(code, new SecretIntent(request.Name!, request.Meta!), now.ToUnixTimeMilliseconds(), IntentTtlMs) },
        };
        var url = $"http://127.0.0.1:{turn.State.Identity.Port}{CredentialsFormat.SecretPagePath}#{CredentialsFormat.SecretCodeKey}={code}";
        turn.Reply(socketId, request.RequestId, new IntakeBody(url, DaemonDb.Iso(now.AddMilliseconds(IntentTtlMs))), WireJsonContext.Default.CredentialsResultFrameIntakeBody);
    }

    private static ReduceResult Resume(DaemonState state, long ticket, ICredentialsResult? result, MessageFacts facts)
    {
        var (credentials, wait) = state.Credentials.Take(ticket);
        if (wait is null)
            return new ReduceResult(state, []);
        var turn = new CredentialsTurn(state with { Credentials = credentials }, facts);
        switch (wait)
        {
            case FrameWait frame:
                FrameResult(turn, frame, result);
                break;
            case ExecWait exec:
                ExecResult(turn, exec, result);
                break;
            case ServiceWait service:
                ServiceApi.Resume(turn, service, result);
                break;
            case IntakeWait intake:
                SecretIntake.Resume(turn, intake, result);
                break;
            case PwExtWait pwExt:
                PwExtResult(turn, pwExt, result);
                break;
            case UpgradeWait upgrade:
                CliGrant.Resume(turn, upgrade, result);
                break;
            case JobCredentialsWait job:
                JobCredentialsRoute.Resume(turn, job, result);
                break;
            case RefreshWait refresh:
                ServiceRefresh.Resume(turn, refresh, result);
                break;
        }
        return turn.Done();
    }

    private static void FrameResult(CredentialsTurn turn, FrameWait frame, ICredentialsResult? result)
    {
        var socketId = frame.SocketId;
        var id = frame.Request.RequestId;
        var json = WireJsonContext.Default;
        switch (result)
        {
            case GrantVerified verified when frame.Step == FrameStep.GrantCheck:
                if (!verified.Valid || turn.State.Sockets.Get(socketId) is not { } socket)
                    turn.Fail(socketId, id, CredentialsReplies.NotAllowed);
                else
                    Dispatch(turn, socket, frame.Request, frame.Request.Grant!.Prefix);
                break;
            case CredentialsAcked:
                turn.Reply<CredentialRecordBody>(socketId, id, null!, json.CredentialsResultFrameCredentialRecordBody);
                break;
            case CredentialRead read:
                turn.Reply(socketId, id, CredentialsReplies.Record(read.Record)!, json.CredentialsResultFrameCredentialRecordBody);
                break;
            case CredentialsListed listed:
                turn.Reply(socketId, id, CredentialsReplies.Summaries(listed.Entries, frame.Prefix), json.CredentialsResultFrameCredentialSummaryBodyArray);
                break;
            case CredentialDeleted deleted:
                turn.Reply(socketId, id, deleted.Existed, json.CredentialsResultFrameBoolean);
                break;
            case GrantCreated created:
                turn.Ask(ticket => frame with { Ticket = ticket }, ticket => new WriteGrantToken(created.Prefix, created.Token) { Ticket = ticket });
                break;
            case GrantTokenWritten written:
                turn.Reply(socketId, id, new GrantPathBody(written.Prefix, written.Path), json.CredentialsResultFrameGrantPathBody);
                break;
            case GrantTokenRemoved removed:
                turn.Ask(ticket => frame with { Ticket = ticket }, ticket => new DeleteGrant(removed.Prefix) { Ticket = ticket });
                break;
            case GrantDeleted deleted:
                turn.Reply(socketId, id, deleted.Existed, json.CredentialsResultFrameBoolean);
                break;
            case GrantsListed grants:
                turn.Reply(socketId, id, CredentialsReplies.Grants(grants.Entries), json.CredentialsResultFrameGrantSummaryBodyArray);
                break;
            case ApprovalSigned signed:
                turn.Reply(socketId, id, signed.Mac.Reveal(), json.CredentialsResultFrameString);
                break;
            case ApprovalVerified verified:
                turn.Reply(socketId, id, verified.Valid, json.CredentialsResultFrameBoolean);
                break;
            default:
                turn.Fail(socketId, id, CredentialsReplies.StorageFailed);
                break;
        }
    }

    private static void StartExec(CredentialsTurn turn, long socketId, CredentialsCliRequest request)
    {
        var bindings = request.Exec!.Bindings;
        foreach (var binding in bindings)
        {
            if (CredentialsFormat.IsApprovalKey(binding.Name))
            {
                turn.Fail(socketId, request.RequestId, CredentialsReplies.ApprovalKeyRefused);
                return;
            }
        }
        turn.Ask(ticket => new ExecWait(ticket, socketId, request, []), ticket => new GetCredential(bindings[0].Name) { Ticket = ticket });
    }

    private static void ExecResult(CredentialsTurn turn, ExecWait exec, ICredentialsResult? result)
    {
        var socketId = exec.SocketId;
        var id = exec.Request.RequestId;
        var spec = exec.Request.Exec!;
        switch (result)
        {
            case CredentialRead read:
                var binding = spec.Bindings[exec.Values.Count];
                if (read.Record is not { } record)
                {
                    turn.Fail(socketId, id, $"No credential named {binding.Name}.");
                    return;
                }
                if (record.Value.Reveal().Length < 4)
                {
                    turn.Fail(socketId, id, $"The credential {binding.Name} is shorter than 4 characters, so its output cannot be scrubbed; exec refuses it.");
                    return;
                }
                var values = new List<Secret>(exec.Values) { record.Value };
                if (values.Count < spec.Bindings.Count)
                    turn.Ask(
                        ticket => exec with { Ticket = ticket, Values = values },
                        ticket => new GetCredential(spec.Bindings[values.Count].Name) { Ticket = ticket }
                    );
                else
                    Prepare(turn, exec with { Values = values });
                return;
            case SealedExecReady ready:
                Launch(turn, exec, ready.Program, ready.Cwd, ready.Env, ready.Dir);
                return;
            case SealedExecRefused refused:
                turn.Fail(socketId, id, refused.Error);
                return;
            default:
                turn.Fail(socketId, id, CredentialsReplies.StorageFailed);
                return;
        }
    }

    private static void Prepare(CredentialsTurn turn, ExecWait exec)
    {
        var spec = exec.Request.Exec!;
        var sealedNames = new List<string>();
        var injection = false;
        foreach (var binding in spec.Bindings)
        {
            if (CredentialsFormat.IsSealed(binding.Name))
                sealedNames.Add(binding.Name);
            injection |= CredentialsFormat.IsInjectionEnvName(binding.Env);
        }
        if (sealedNames.Count == 0)
        {
            Launch(turn, exec, spec.Argv[0], spec.Cwd, spec.Env, null);
            return;
        }
        if (injection)
        {
            turn.Fail(exec.SocketId, exec.Request.RequestId, "credentials exec with pw/ values refuses to bind a loader, runtime or PATH variable.");
            return;
        }
        turn.Ask(ticket => exec with { Ticket = ticket }, ticket => new PrepareSealedExec(spec.Argv[0], spec.Cwd, sealedNames, spec.Env) { Ticket = ticket });
    }

    private static void Launch(
        CredentialsTurn turn,
        ExecWait exec,
        string program,
        string cwd,
        IReadOnlyList<KeyValuePair<string, string>> baseEnv,
        string? copyDir
    )
    {
        if (turn.State.Sockets.Get(exec.SocketId) is null)
        {
            if (copyDir is not null)
                turn.Effects.Add(new RemoveExecCopy(copyDir));
            return;
        }
        var spec = exec.Request.Exec!;
        var environment = new Dictionary<string, string?>(ProcessEnvironment.Comparer);
        foreach (var (name, value) in baseEnv)
            environment[name] = value;
        for (var i = 0; i < spec.Bindings.Count; i++)
            environment[spec.Bindings[i].Env] = exec.Values[i].Reveal();
        var credentials = turn.State.Credentials;
        var ticket = credentials.NextTicket;
        var key = $"{ExecKeyPrefix}{ticket}";
        var pending = new PendingExec(exec.Request.RequestId, exec.SocketId, key)
        {
            CopyDir = copyDir,
            Command = spec.Argv[0],
            SendKey = -ticket,
        };
        turn.State = turn.State with { Credentials = credentials with { Execs = [.. credentials.Execs, pending], NextTicket = ticket + 1 } };
        var arguments = new string[spec.Argv.Count - 1];
        for (var i = 1; i < spec.Argv.Count; i++)
            arguments[i - 1] = spec.Argv[i];
        turn.Effects.Add(new StartChild(key, new ProcessStart(program, arguments) { Cwd = cwd, Environment = environment })
            {
                Values = exec.Values,
                DrainGraceMs = ChildInterpreter.DefaultGraceMs,
                DrainsAllOutput = true,
            }
        );
    }

    private static ReduceResult StartFailed(DaemonState state, string key)
    {
        if (state.Credentials.FindExec(key) is not { } exec)
            return new ReduceResult(state, []);
        var turn = new CredentialsTurn(state with { Credentials = state.Credentials.WithoutExec(key) }, default);
        if (exec.CopyDir is { } dir)
            turn.Effects.Add(new RemoveExecCopy(dir));
        turn.Fail(exec.SocketId, exec.RequestId, $"Could not start {exec.Command}.");
        return turn.Done();
    }

    private static ReduceResult Output(DaemonState state, ChildOutput output)
    {
        if (output.Data.IsEmpty || state.Credentials.FindExec(output.Key) is not { } exec || state.Sockets.Get(exec.SocketId) is not { } socket)
            return new ReduceResult(state, [new AckChildOutput(output.Key)]);
        var stream = output.Stream == ChildStream.Stdout ? "stdout" : "stderr";
        return new ReduceResult(
            state,
            [
                new SendFrame(
                    socket.SocketId,
                    CredentialsReplies.Output(CredentialsReplies.SessionIdOf(socket), exec.RequestId, stream, Encoding.UTF8.GetString(output.Data.Span))
                )
                {
                    CompletionKey = exec.SendKey,
                },
            ]
        );
    }

    private static ReduceResult Completed(DaemonState state, SendCompleted completed) =>
        completed.Key < 0 && state.Credentials.FindSender(completed.Key) is { } exec
            ? new ReduceResult(state, [new AckChildOutput(exec.ChildKey)])
            : new ReduceResult(state, []);

    private static ReduceResult Exited(DaemonState state, ChildExited exited)
    {
        if (state.Credentials.FindExec(exited.Key) is not { } exec)
            return new ReduceResult(state, []);
        var turn = new CredentialsTurn(state with { Credentials = state.Credentials.WithoutExec(exited.Key) }, default);
        if (exec.CopyDir is { } dir)
            turn.Effects.Add(new RemoveExecCopy(dir));
        turn.Reply(exec.SocketId, exec.RequestId, new ExecExitBody(exited.ExitCode), WireJsonContext.Default.CredentialsResultFrameExecExitBody);
        return turn.Done();
    }

    private static ReduceResult Closed(DaemonState state, SocketClosed closed)
    {
        List<IDaemonEffect>? kills = null;
        foreach (var exec in state.Credentials.Execs)
        {
            if (exec.SocketId == closed.SocketId)
                (kills ??= []).Add(new KillChild(exec.ChildKey));
        }
        return new ReduceResult(state, kills ?? []);
    }
}

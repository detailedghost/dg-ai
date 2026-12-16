using Dg.Core.Paths;
using System.Buffers;
using System.Text;
using Dg.Core.Json;
using Dg.Core.Process;
using Dg.Daemon.Http;
using Dg.Daemon.Runtime;
using Dg.Daemon.Sessions;
using Dg.Daemon.Sockets;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Dispatch;

/// <summary>dispatchCommand and executeCommand of the Bun daemon over store, lookup and child effects.</summary>
public static class DispatchReducer
{
    public const string KeyPrefix = "dispatch-";
    public const string TimeoutPrefix = "dispatch-timeout:";

    public static bool Handles(IDaemonMessage message) =>
        message
            is CommandInvocationRequested
                or CommandManifestRead
                or DispatchLaunchChecked
                or CommandInvocationInserted
                or StoreAcked { Effect: UpdateCommandInvocationResult }
                or EffectFailed { Effect: ReadCommandManifest or CheckDispatchLaunch or InsertCommandInvocation or UpdateCommandInvocationResult }
        || message is EffectFailed { Effect: StartChild start } && IsOwn(start.Key)
        || message is ChildOutput output && IsOwn(output.Key)
        || message is ChildExited exited && IsOwn(exited.Key)
        || message is ChildWaited waited && IsOwn(waited.Key)
        || message is ChildStartFailed failed && IsOwn(failed.Key)
        || message is TimerFired timer && timer.Key.StartsWith(TimeoutPrefix, StringComparison.Ordinal);

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message switch
        {
            CommandInvocationRequested requested => Requested(state, requested, facts),
            CommandManifestRead read => ManifestRead(state, read),
            DispatchLaunchChecked launch => LaunchChecked(state, launch),
            CommandInvocationInserted inserted => Inserted(state, inserted),
            StoreAcked { Effect: UpdateCommandInvocationResult update } => Recorded(state, update.Id),
            EffectFailed { Effect: InsertCommandInvocation } failed => InsertFailed(state, failed.Reason),
            EffectFailed { Effect: UpdateCommandInvocationResult update } => RecordFailed(state, update.Id),
            EffectFailed { Effect: StartChild start } => StartFailed(state, new ChildStartFailed(start.Key, null, "")),
            EffectFailed => PendingFailed(state),
            ChildOutput output => Output(state, output),
            ChildWaited waited => Waited(state, waited),
            ChildExited exited => Exited(state, exited),
            ChildStartFailed failed => StartFailed(state, failed),
            TimerFired timer => TimedOut(state, timer.Key[TimeoutPrefix.Length..]),
            _ => throw new InvalidOperationException($"unhandled message {message.GetType().Name}"),
        };

    private static bool IsOwn(string key) => key.StartsWith(KeyPrefix, StringComparison.Ordinal) && !key.StartsWith(TimeoutPrefix, StringComparison.Ordinal);

    private static ReduceResult Unchanged(DaemonState state) => new(state, []);

    private static DaemonState With(DaemonState state, DispatchState dispatch) => state with { Dispatch = dispatch };

    private static ReduceResult Requested(DaemonState state, CommandInvocationRequested requested, MessageFacts facts)
    {
        var random = facts.Random ?? throw new InvalidOperationException("the message carries no random block");
        var pending = new PendingInvocation(requested.SocketId, requested.SessionId, requested.Label, requested.Params, SessionIds.UuidFrom(random.IdBytes.Span), facts.Now);
        return new ReduceResult(With(state, state.Dispatch with { Pending = pending }), [new ReadCommandManifest(requested.SessionId)]);
    }

    private static ReduceResult ManifestRead(DaemonState state, CommandManifestRead read)
    {
        if (state.Dispatch.Pending is not { } pending || pending.SessionId != read.SessionId)
            return Unchanged(state);
        if (Find(read.Commands, pending.Label) is not { } entry)
            return Refuse(state, pending, $"no published command named \"{pending.Label}\" for this session");
        if (state.Sessions.Get(pending.SessionId) is not { State: SessionState.Active } session)
            return Refuse(state, pending, "session is no longer active");
        var argv = DispatchArgv.Substitute(entry, pending.Params);
        var limits = DispatchLimits.Resolve(entry.TryGetProperty("limits", out var overrides) ? overrides : null);
        var next = pending with
        {
            Cwd = session.Cwd,
            Argv = argv.IsOk ? argv.Value : null,
            ArgvError = argv.IsOk ? null : argv.Error,
            Limits = limits,
        };
        var executable = argv.IsOk && argv.Value.Count > 0 ? argv.Value[0] : null;
        return new ReduceResult(With(state, state.Dispatch with { Pending = next }), [new CheckDispatchLaunch(session.Cwd, executable)]);
    }

    private static JsValue? Find(JsValue? commands, string label)
    {
        if (commands is not { Kind: JsKind.Array })
            return null;
        foreach (var entry in commands.Items)
        {
            if (entry.TryGetProperty("label", out var named) && named is { Kind: JsKind.String } && named.AsString() == label)
                return entry;
        }
        return null;
    }

    private static ReduceResult LaunchChecked(DaemonState state, DispatchLaunchChecked launch)
    {
        if (state.Dispatch.Pending is not { Limits: { } limits } pending)
            return Unchanged(state);
        if (!launch.CwdExists)
            return Refuse(state, pending, $"session working directory no longer exists: {pending.Cwd}");
        if (pending.ArgvError is { } argvError || pending.Argv is not { } argv)
            return Refuse(state, pending, pending.ArgvError ?? "command failed");
        if (ExecutableCheck.Verdict(argv.Count > 0 ? argv[0] : null, launch.Lookup) is { } stale)
            return Refuse(state, pending, $"command \"{pending.Label}\" {stale}");
        var admitted = DispatchAdmission.TryAdmit(state.Dispatch, pending.SessionId, pending.Label, limits, pending.Now.ToUnixTimeMilliseconds());
        if (!admitted.Ok)
            return Refuse(With(state, admitted.State), pending, admitted.Reason!);
        return new ReduceResult(
            With(state, admitted.State with { Pending = pending with { Env = launch.Env } }),
            [new InsertCommandInvocation(pending.SessionId, pending.Id, argv, pending.Label, pending.Now)]
        );
    }

    private static ReduceResult Refuse(DaemonState state, PendingInvocation pending, string error) =>
        new(With(state, state.Dispatch with { Pending = null }), [new SendFrame(pending.SocketId, Result(pending.SessionId, false, null, error))]);

    private static ReduceResult Inserted(DaemonState state, CommandInvocationInserted inserted)
    {
        if (state.Dispatch.Pending is not { Argv: { } argv, Limits: { } limits } pending || pending.Id != inserted.Id)
            return Unchanged(state);
        var key = KeyPrefix + state.Dispatch.NextKey.ToString(System.Globalization.CultureInfo.InvariantCulture);
        var running = new RunningInvocation(key, pending.SocketId, pending.SessionId, pending.Id, inserted.Seq, argv[0], limits);
        var environment = new Dictionary<string, string?>(ProcessEnvironment.Comparer);
        foreach (var (name, value) in pending.Env ?? new Dictionary<string, string>())
            environment[name] = value;
        var arguments = new string[argv.Count - 1];
        for (var i = 1; i < argv.Count; i++)
            arguments[i - 1] = argv[i];
        var start = new ProcessStart(argv[0], arguments) { Cwd = pending.Cwd, Environment = environment };
        var dispatch = state.Dispatch with
        {
            Pending = null,
            NextKey = state.Dispatch.NextKey + 1,
            Running = state.Dispatch.Running.SetItem(key, running),
        };
        return new ReduceResult(
            With(state, dispatch),
            [new StartTimer(running.TimeoutKey, TimeSpan.FromMilliseconds(limits.TimeoutMs)), new StartChild(key, start) { ReportsStartFailure = true, DrainGraceMs = DispatchLimits.KillGraceMs }]
        );
    }

    private static ReduceResult InsertFailed(DaemonState state, string reason)
    {
        if (state.Dispatch.Pending is not { } pending)
            return Unchanged(state);
        var released = DispatchAdmission.Release(state.Dispatch, pending.SessionId) with { Pending = null };
        return new ReduceResult(With(state, released), [new SendFrame(pending.SocketId, Result(pending.SessionId, false, null, reason))]);
    }

    private static ReduceResult PendingFailed(DaemonState state) =>
        state.Dispatch.Pending is { } pending ? new ReduceResult(
                With(state, state.Dispatch with { Pending = null }),
                [new CloseSocket(pending.SocketId, SocketLimits.InternalErrorCloseCode, SocketLimits.InternalErrorReason)]
            )
            : Unchanged(state);

    private static ReduceResult Output(DaemonState state, ChildOutput output)
    {
        List<IDaemonEffect> effects = [new AckChildOutput(output.Key)];
        if (!state.Dispatch.Running.TryGetValue(output.Key, out var running) || running.Capped || running.Writing)
            return new ReduceResult(state, effects);
        var total = running.TotalBytes + output.RawLength;
        RunningInvocation next;
        if (total > running.Limits.MaxOutputBytes)
        {
            next = running with { TotalBytes = total, Capped = true, KilledFor = KillReason.OutputCap };
            effects.Add(new KillChild(output.Key, DispatchLimits.KillGraceMs));
        }
        else
        {
            var text = Encoding.UTF8.GetString(output.Data.Span);
            next = output.Stream == ChildStream.Stdout
                ? running with { TotalBytes = total, Stdout = running.Stdout + text }
                : running with { TotalBytes = total, Stderr = running.Stderr + text };
        }
        return new ReduceResult(With(state, state.Dispatch with { Running = state.Dispatch.Running.SetItem(output.Key, next) }), effects);
    }

    private static ReduceResult Waited(DaemonState state, ChildWaited waited)
    {
        if (!state.Dispatch.Running.TryGetValue(waited.Key, out var running) || running.Writing)
            return Unchanged(state);
        return new ReduceResult(
            With(state, state.Dispatch with { Running = state.Dispatch.Running.SetItem(waited.Key, running with { Waited = true }) }),
            [new CancelTimer(running.TimeoutKey)]
        );
    }

    private static ReduceResult TimedOut(DaemonState state, string key)
    {
        if (!state.Dispatch.Running.TryGetValue(key, out var running) || running.Writing || running.Waited)
            return Unchanged(state);
        return new ReduceResult(
            With(state, state.Dispatch with { Running = state.Dispatch.Running.SetItem(key, running with { KilledFor = KillReason.Timeout }) }),
            [new KillChild(key, DispatchLimits.KillGraceMs) { KeepsOutput = true }]
        );
    }

    private static ReduceResult Exited(DaemonState state, ChildExited exited)
    {
        if (!state.Dispatch.Running.TryGetValue(exited.Key, out var running) || running.Writing)
            return Unchanged(state);
        var limits = running.Limits;
        var finished = running.KilledFor switch
        {
            KillReason.OutputCap => running with
            {
                Stdout = $"{running.Stdout}\n[...output truncated at {JsNumberText.Of(limits.MaxOutputBytes)} bytes (combined stdout+stderr)]",
                FailureReason = $"combined output truncated at {JsNumberText.Of(limits.MaxOutputBytes)} bytes; command killed",
            },
            KillReason.Timeout => running with { FailureReason = $"command timed out after {JsNumberText.Of(limits.TimeoutMs)}ms and was killed" },
            _ when exited.ExitCode != 0 => running with { FailureReason = $"command exited with status {exited.ExitCode}" },
            _ => running with { ExitOk = true },
        };
        return Record(state, finished, truncated: running.KilledFor == KillReason.OutputCap);
    }

    private static ReduceResult StartFailed(DaemonState state, ChildStartFailed failed)
    {
        if (!state.Dispatch.Running.TryGetValue(failed.Key, out var running) || running.Writing)
            return Unchanged(state);
        var reason = failed.Code == "ENOENT"
            ? $"executable not found (ENOENT): {running.Program}"
            : $"failed to start \"{running.Program}\": {failed.Reason}";
        return Record(state, running with { Stdout = "", Stderr = "", FailureReason = reason }, truncated: false);
    }

    private static ReduceResult Record(DaemonState state, RunningInvocation finished, bool truncated)
    {
        var writing = finished with { Writing = true };
        return new ReduceResult(
            With(state, state.Dispatch with { Running = state.Dispatch.Running.SetItem(finished.Key, writing) }),
            [
                new CancelTimer(finished.TimeoutKey),
                new UpdateCommandInvocationResult(finished.Seq, finished.SessionId, finished.Id, finished.Stdout, finished.Stderr, truncated),
            ]
        );
    }

    private static RunningInvocation? ById(DispatchState dispatch, string id)
    {
        foreach (var running in dispatch.Running.Values)
        {
            if (running.Writing && running.Id == id)
                return running;
        }
        return null;
    }

    private static ReduceResult Recorded(DaemonState state, string id)
    {
        if (ById(state.Dispatch, id) is not { } running)
            return Unchanged(state);
        var released = DispatchAdmission.Release(state.Dispatch, running.SessionId);
        var payload = running.ExitOk
            ? Result(running.SessionId, true, running.Stdout, null)
            : Result(running.SessionId, false, running.Stdout.Length > 0 ? running.Stdout : null, running.FailureReason ?? "command failed");
        return new ReduceResult(With(state, released with { Running = released.Running.Remove(running.Key) }), [new SendFrame(running.SocketId, payload)]);
    }

    private static ReduceResult RecordFailed(DaemonState state, string id)
    {
        if (ById(state.Dispatch, id) is not { } running)
            return Unchanged(state);
        var released = DispatchAdmission.Release(state.Dispatch, running.SessionId);
        return new ReduceResult(
            With(state, released with { Running = released.Running.Remove(running.Key) }),
            [new CloseSocket(running.SocketId, SocketLimits.InternalErrorCloseCode, SocketLimits.InternalErrorReason)]
        );
    }

    /// <summary>The command-result frame in the Bun key order: ok, then output or error, then output after an error.</summary>
    internal static byte[] Result(string sessionId, bool ok, string? output, string? error)
    {
        var buffer = new ArrayBufferWriter<byte>(256);
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("sessionId");
        writer.String(sessionId);
        writer.PropertyName("protocolVersion");
        writer.Number(ChatFormat.ProtocolVersion);
        writer.PropertyName("type");
        writer.String("command-result");
        writer.PropertyName("ok");
        writer.Bool(ok);
        if (error is not null)
        {
            writer.PropertyName("error");
            writer.String(error);
        }
        if (output is not null)
        {
            writer.PropertyName("output");
            writer.String(output);
        }
        writer.EndObject();
        return buffer.WrittenSpan.ToArray();
    }
}

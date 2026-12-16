using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.Sessions;
using Dg.Daemon.Sockets;
using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

public sealed class TurnEngine(DaemonState initial, Reducer reduce, ITurnPorts ports)
{
    public const int MaxDepth = 64;

    private DaemonState _state = initial;
    private bool _cut;
    private long _answered;

    public DaemonState State => Volatile.Read(ref _state);

    public void Run(IDaemonMessage message)
    {
        ArgumentNullException.ThrowIfNull(message);
        _cut = false;
        _answered = 0;
        Step(message, 0);
        if (_cut)
        {
            _cut = false;
            AnswerRequest(RequestIdOf(message), 0);
        }
    }

    private void Step(IDaemonMessage message, int depth)
    {
        if (_cut)
            return;
        if (depth > MaxDepth)
        {
            _cut = true;
            ports.Log(DaemonLogLevel.Warn, "turn depth exceeded");
            return;
        }
        ReduceResult result;
        try
        {
            result = reduce(_state, message, ports.FactsFor(message));
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            Fail(message, ex, depth);
            return;
        }
        Volatile.Write(ref _state, result.State);
        foreach (var listed in result.Effects)
        {
            if (_cut)
                return;
            var effect = listed;
            if (effect is IGuardedEffect guarded)
            {
                if (!guarded.Holds(_state))
                    continue;
                if (guarded.Message is { } step)
                {
                    Step(step, depth + 1);
                    continue;
                }
                effect = guarded.Effect!;
            }
            Apply(effect, depth);
        }
    }

    private void Apply(IDaemonEffect effect, int depth)
    {
        ports.Observe(effect);
        if (effect is Respond respond)
            _answered = respond.RequestId;
        if (effect is Raise raise)
        {
            Step(raise.Message, depth + 1);
            return;
        }
        IDaemonMessage? next;
        try
        {
            next = ports.Execute(effect);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            var reason = effect is IQuietEffect ? ex.GetType().Name : OneLine(ex.Message);
            ports.Log(DaemonLogLevel.Error, $"effect {effect.GetType().Name} failed: {reason}");
            next = new EffectFailed(effect, reason);
        }
        if (next is not null)
            Step(next, depth + 1);
    }

    private void Fail(IDaemonMessage message, Exception failure, int depth)
    {
        ports.Log(DaemonLogLevel.Error, $"reducer failed for {message.GetType().Name}: {OneLine(failure.Message)}");
        if (SocketOf(message) is { } socketId)
            Apply(new CloseSocket(socketId, SocketLimits.InternalErrorCloseCode, SocketLimits.InternalErrorReason), depth);
        AnswerRequest(RequestIdOf(message), depth);
    }

    private void AnswerRequest(long requestId, int depth)
    {
        if (requestId == 0 || requestId == _answered)
            return;
        Apply(new Respond(requestId, DaemonResponse.InternalError), depth);
        if (_state.Http.Pending.ContainsKey(requestId))
            Step(new HttpClientAborted(requestId), depth + 1);
    }

    private static long? SocketOf(IDaemonMessage message) =>
        message switch
        {
            SocketFrameReceived received => received.SocketId,
            HandshakeReceived handshake => handshake.SocketId,
            _ => null,
        };

    private static long RequestIdOf(IDaemonMessage message) =>
        message switch
        {
            HttpRequestReceived received => received.RequestId,
            HttpBodyRead read => read.RequestId,
            CwdResolved resolved => resolved.RequestId,
            EffectFailed { Effect: ReadBody read } => read.RequestId,
            _ => 0,
        };

    private static string OneLine(string text) => text.ReplaceLineEndings(" ");
}

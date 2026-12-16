using System.Text.Json.Serialization.Metadata;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Credentials;

/// <summary>Collects the state and effects of one credentials reduce step.</summary>
internal sealed class CredentialsTurn(DaemonState state, MessageFacts facts)
{
    public DaemonState State { get; set; } = state;

    public MessageFacts Facts => facts;

    public List<IDaemonEffect> Effects { get; } = [];

    public void Ask(Func<long, ACredentialsWait> wait, Func<long, ICredentialsEffect> effect)
    {
        var (credentials, ticket) = State.Credentials.Wait(wait);
        State = State with { Credentials = credentials };
        Effects.Add(effect(ticket));
    }

    public void Reply<T>(long socketId, string requestId, T value, JsonTypeInfo<CredentialsResultFrame<T>> info)
    {
        if (State.Sockets.Get(socketId) is { } socket)
            Effects.Add(new SendFrame(socketId, CredentialsReplies.Ok(CredentialsReplies.SessionIdOf(socket), requestId, value, info)));
    }

    public void Fail(long socketId, string requestId, string error)
    {
        if (State.Sockets.Get(socketId) is { } socket)
            Effects.Add(new SendFrame(socketId, CredentialsReplies.Error(CredentialsReplies.SessionIdOf(socket), requestId, error)));
    }

    public void Respond(long requestId, Dg.Daemon.Host.DaemonResponse response) => Effects.Add(new Dg.Daemon.Http.Respond(requestId, response));

    public ReduceResult Done() => new(State, Effects);
}

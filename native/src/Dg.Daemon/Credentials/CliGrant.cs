using Dg.Core.Credentials;
using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.Sockets;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Credentials;

/// <summary>The grant branch of the /cli upgrade: both grant headers and no session id; the socket gets no session capability.</summary>
internal static class CliGrant
{
    public static ReduceResult? Upgrade(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts)
    {
        if (
            HostGuard.IsBrowserOrigin(head.Header("Origin"))
            || head.Header(CliWire.GrantPrefixHeader) is not { } prefix
            || head.Header(CliWire.GrantTokenHeader) is not { } token
            || head.Header(CliWire.SessionIdHeader) is not null
        )
            return null;
        var turn = new CredentialsTurn(state, facts);
        var canUpgrade = WsUpgrade.CanUpgrade(head);
        turn.Ask(
            ticket => new UpgradeWait(ticket, requestId, canUpgrade),
            ticket => new VerifyGrant(prefix, new Secret(token), facts.Now) { Ticket = ticket }
        );
        return turn.Done();
    }

    public static void Resume(CredentialsTurn turn, UpgradeWait wait, ICredentialsResult? result)
    {
        if (result is GrantVerified { Valid: true })
            turn.Effects.Add(HttpReducer.UpgradeResponse(wait.RequestId, wait.CanUpgrade));
        else
            turn.Respond(
                wait.RequestId,
                result is GrantVerified ? HttpAnswers.Refuse(401, "refused: invalid or unknown session capability") : DaemonResponse.InternalError
            );
    }
}

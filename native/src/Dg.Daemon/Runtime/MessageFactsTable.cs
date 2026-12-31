using Dg.Core.Redact;
using Dg.Daemon.Credentials;
using Dg.Daemon.Dispatch;
using Dg.Daemon.Overwatch;
using Dg.Daemon.Relay;
using Dg.Daemon.Http;
using Dg.Daemon.Jobs;
using Dg.Daemon.Serve;
using Dg.Daemon.Services;
using Dg.Daemon.Log;
using Dg.Daemon.Sessions;
using Dg.Daemon.Sockets;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Runtime;

public static class MessageFactsTable
{
    public static MessageFacts For(IDaemonMessage message, DateTimeOffset now, DaemonLogger logger, FactSources? sources = null)
    {
        var facts = new MessageFacts(now);
        switch (message)
        {
            case HttpRequestReceived received when HttpRoutes.Find(HttpRoutes.Table, received.Head) is { } route:
                facts = facts with
                {
                    LastError = route.NeedsLastError && logger.LastError is { } raw ? Redaction.Text(raw) : null,
                    OwnerToken = route.NeedsOwner ? sources?.OwnerToken : null,
                    PinnedOrigin = route.NeedsPinned ? sources?.PinnedOrigin : null,
                    Random = route.NeedsRandom ? sources?.NewRandomBlock() : null,
                    JobsConfig = route.NeedsJobsConfig ? sources?.JobsConfig : null,
                    PwPhiSites = route.NeedsPhiSites ? sources?.PwPhiSites() : null,
                };
                if (sources is not null && JobCredentialsRoute.Matches(received.Head.Path, out _))
                {
                    var (config, unreadable) = sources.JobsConfigStrict;
                    facts = facts with { JobsConfig = config, JobsConfigUnreadable = unreadable };
                }
                break;
            case Started
                or SessionsChanged
                or ActivityNoted
                or TimerFired { Key: SessionsReducer.IdleKey }
                or JobTick
                or JobRunRequested
                or JobSummariesRead
                or ServiceStartRequested
                or ServiceStopRequested
                or ServicesAutostartRequested:
                facts = facts with { JobsConfig = sources?.JobsConfig };
                break;
            case ServiceRefreshRequested when sources is not null:
                var (strict, broken) = sources.JobsConfigStrict;
                facts = facts with { JobsConfig = strict, JobsConfigUnreadable = broken };
                break;
            case CredentialsRequested { Request.Operation: "intake" }:
                facts = facts with { PinnedOrigin = sources?.PinnedOrigin, Random = sources?.NewRandomBlock() };
                break;
            case CredentialsRequested:
                facts = facts with { PinnedOrigin = sources?.PinnedOrigin };
                break;
            case OverwatchRequested or CommandInvocationRequested:
                facts = facts with { PinnedOrigin = sources?.PinnedOrigin, Random = sources?.NewRandomBlock() };
                break;
            case SocketFrameReceived frame:
                facts = facts with { PinnedOrigin = sources?.PinnedOrigin, PwPhiSites = NeedsPhiSites(frame.Payload.Span) ? sources?.PwPhiSites() : null };
                break;
            case HandshakeReceived:
                facts = facts with { PinnedOrigin = sources?.PinnedOrigin, PwPhiSites = sources?.PwPhiSites() };
                break;
            case SessionCreated:
                facts = facts with { PinnedOrigin = sources?.PinnedOrigin };
                break;
            case SessionClosed:
                facts = facts with { PinnedOrigin = TryPinnedOrigin(sources, logger) };
                break;
            case HttpBodyRead or CwdResolved or SessionsLoaded or CliSendAccepted:
                facts = facts with { Random = sources?.NewRandomBlock() };
                break;
        }
        return facts;
    }

    private static bool NeedsPhiSites(ReadOnlySpan<byte> payload) =>
        (payload.IndexOf("cli-pw-ext-request"u8) >= 0 || payload.IndexOf("keepalive"u8) >= 0 || payload.IndexOf("\\u"u8) >= 0)
        && RelayRaw.Scan(payload).Type is PwExtFormat.CliRequestType or "keepalive";

    private static string? TryPinnedOrigin(FactSources? sources, DaemonLogger logger)
    {
        try
        {
            return sources?.PinnedOrigin;
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            logger.Warn($"pinned origin unreadable while closing a session: {ex.Message.ReplaceLineEndings(" ")}");
            return null;
        }
    }
}

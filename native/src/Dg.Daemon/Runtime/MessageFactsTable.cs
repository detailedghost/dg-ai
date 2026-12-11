using Dg.Core.Redact;
using Dg.Daemon.Http;
using Dg.Daemon.Log;
using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

public static class MessageFactsTable
{
    public static MessageFacts For(IDaemonMessage message, DateTimeOffset now, DaemonLogger logger) =>
        message switch
        {
            HttpRequestReceived received when NeedsLastError(received) => new MessageFacts(now)
            {
                LastError = logger.LastError is { } raw ? Redaction.Text(raw) : null,
            },
            _ => new MessageFacts(now),
        };

    private static bool NeedsLastError(HttpRequestReceived received) =>
        HttpRoutes.Find(HttpRoutes.Table, received.Head) is { NeedsLastError: true };
}

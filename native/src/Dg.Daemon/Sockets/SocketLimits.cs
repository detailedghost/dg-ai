using System.Text;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Sockets;

public static class SocketLimits
{
    public const int InvalidFrameBudget = 10;
    public const int PayloadHeadroomBytes = 4096;
    public const int AgentGoneDelayMs = 100;
    public const int MaxPwExtVerbs = ConnectFrame.MaxPwExtVerbs;
    public const int MaxPwExtVerbChars = ConnectFrame.MaxPwExtVerbChars;
    public const string TransportErrorSessionId = "transport-error";
    public const string BudgetReason = "invalid frame budget exceeded";
    public const string InternalErrorReason = "internal error";
    public const int BudgetCloseCode = 1008;
    public const int InternalErrorCloseCode = 1011;
    public const int GoingAwayCloseCode = 1001;
    public const string AgentGonePrefix = "agent-gone:";
    public const string RecvTimeoutPrefix = "cli-recv-timeout:";
    public const string RecvBackstopPrefix = "cli-recv-backstop:";
    public const string ManifestPrefix = "cli-manifest:";
    public const string StartLinkPrefix = "start-link:";

    private const string MinimalPeekedMessage =
        "{\"seq\":1,\"id\":\"a\",\"role\":\"user\",\"body\":\"\",\"createdAt\":\"2024-01-01T00:00:00.000Z\"}";

    public static int HistoryTailRowLimit { get; } =
        (int)Math.Ceiling((double)ChatFormat.MaxPayloadBytes / (Encoding.UTF8.GetByteCount(MinimalPeekedMessage) + 1));

    public static string AgentGoneKey(string sessionId, long seq) => $"{AgentGonePrefix}{sessionId}:{seq}";

    public static string RecvTimeoutKey(long recvId) => $"{RecvTimeoutPrefix}{recvId}";

    public static string RecvBackstopKey(long recvId) => $"{RecvBackstopPrefix}{recvId}";

    public static string ManifestKey(long seq) => $"{ManifestPrefix}{seq}";

    public static string StartLinkKey(long requestId) => $"{StartLinkPrefix}{requestId}";

    public static bool TryParseKey(string key, string prefix, out long value)
    {
        value = 0;
        return key.StartsWith(prefix, StringComparison.Ordinal) && long.TryParse(key.AsSpan(prefix.Length), out value);
    }

    public static bool TryParseAgentGoneKey(string key, out long seq)
    {
        seq = 0;
        var colon = key.LastIndexOf(':');
        return colon > AgentGonePrefix.Length - 1 && long.TryParse(key.AsSpan(colon + 1), out seq);
    }
}

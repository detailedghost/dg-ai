namespace Dg.Daemon.Tests.Rig;

internal static class RelayTexts
{
    public const string PwExtActive = "pw --ext requires an active dg session.";
    public const string PwExtUsed = "pw --ext requestId was already used on this session; send a new one.";
    public const string PwExtTooMany = "pw --ext has too many pending requests; wait for the open requests to finish.";
    public const string PwExtMultiple = "Multiple extension peers make the pw --ext request ambiguous; keep one extension connected to this session.";
    public const string PwExtOldVersion = "pw --ext requires dg-ai-extension 8.0.0 or newer; update the extension, reload it, and reconnect this session.";
    public const string PwExtClosed = "pw --ext session closed before the extension replied.";
    public const string PwExtExtensionGone = "pw --ext extension disconnected before replying.";
    public const string PwExtSendFailed = "pw --ext request could not be sent; reconnect the extension.";
    public const string PwExtStopped = "The person clicked Stop in the browser; pw --ext is off for this dg session. Nothing ran. Next: start a new dg session.";
    public const string PwExtOversized = "pw --ext result could not be delivered: it exceeded the relay size limit";

    public const string InboxActive = "Inbox requires an active dg session.";
    public const string InboxTooMany = "Inbox has too many pending requests from this client; wait for existing work to finish.";
    public const string InboxUsed = "Inbox requestId was already used; create a new requestId.";
    public const string InboxCapacity = "Inbox request capacity reached; finish pending work or start a new session.";
    public const string InboxMultiple = "Multiple extension peers make the inbox request ambiguous; keep one extension connected to this session.";
    public const string InboxOldVersion = "Inbox requires dg extension 1.11.0 or newer; update the extension, reload it, and reconnect this session.";
    public const string InboxTimeout = "Inbox extension request timed out; check the authenticated Proton tab and retry with a new requestId.";
    public const string InboxClosed = "Inbox session closed before the extension replied.";
    public const string InboxExtensionGone = "Inbox extension disconnected before replying.";
    public const string InboxSendFailed = "Inbox extension request could not be sent; reconnect the extension.";
    public const string InboxStorage = "Inbox configuration storage failed; check daemon health and encryption key access.";

    public const string ProtoActive = "Prototype --ext requires an active dg session.";
    public const string ProtoUsed = "Prototype requestId was already used on this session; send a new one.";
    public const string ProtoTooMany = "Prototype has too many pending requests from this client; wait for existing work to finish.";
    public const string ProtoCapacity = "Prototype request capacity reached; finish pending work or start a new session.";
    public const string ProtoMultiple = "Multiple extension peers make the prototype request ambiguous; keep one extension connected to this session.";
    public const string ProtoDuplicate = "duplicate requestId";
    public const string ProtoClosed = "Prototype session closed before the extension replied.";
    public const string ProtoExtensionGone = "Prototype extension disconnected before replying.";
    public const string ProtoSendFailed = "Prototype extension request could not be sent; reconnect the extension.";
    public const string ProtoUnreadable = "Prototype result exceeded the relay size limit and could not be delivered.";

    public static string PwExtNoPeer(string sessionId) =>
        $"No extension peer on session {sessionId}. Pair the dg-ai-extension with this session, then retry. Run dg doctor pw for the steps.";

    public static string PwExtVerbRefused(string verb) =>
        $"pw --ext {verb} needs a newer dg-ai-extension; update the extension, reload it, and reconnect this session.";

    public static string PwExtTimeout(int ms) => $"pw --ext timed out after {ms}ms; the extension was told to cancel it.";

    public static string ProtoRejected(string detail) => $"Prototype result could not be delivered: {detail}";

    public static string ProtoTimeoutQuiet(string phase, int ms, string pageUrl) =>
        $"Prototype {phase} timed out after {ms}ms with no report from the extension. It may not have loaded {pageUrl} in a paired browser, or it predates this change; rebuild and reload the unpacked extension and retry.";

    public static string ProtoTimeoutReported(string phase, int ms, string status) =>
        $"Prototype {phase} timed out after {ms}ms; last report from the extension: {status}.";

    public static string Oversize(int bytes) => $"payload of {bytes} bytes exceeds CHAT_MAX_PAYLOAD_BYTES (1048576)";

    public static string NoPeerStem(string sessionId) => $"No extension peer on session {sessionId}.";
}

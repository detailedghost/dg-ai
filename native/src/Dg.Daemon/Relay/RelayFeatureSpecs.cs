using System.Globalization;
using Dg.Daemon.Sockets;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Relay;

public sealed record RelayFeatureSpec(RelayFeatureId Id, RelayCaps Caps, IReadOnlyList<RelayCheck> Checks, RelayStrings Strings, bool FailAllOnUnreadable)
{
    public string Name => RelayRoutes.NameOf(Id);

    public string CliResultType => RelayRoutes.TypeOf(Id, RelayRole.CliResult)!;

    public string BrowserRequestType => RelayRoutes.TypeOf(Id, RelayRole.BrowserRequest)!;

    public string BrowserResultType => RelayRoutes.TypeOf(Id, RelayRole.BrowserResult)!;

    public string? BrowserCancelType => RelayRoutes.TypeOf(Id, RelayRole.BrowserCancel);

    public static RelayFeatureSpec Of(RelayFeatureId feature) =>
        feature switch
        {
            RelayFeatureId.Inbox => InboxRelay.Spec,
            RelayFeatureId.Proto => ProtoRelay.Spec,
            _ => PwExtRelay.Spec,
        };
}

public static class InboxRelay
{
    public static RelayFeatureSpec Spec { get; } =
        new(
            RelayFeatureId.Inbox,
            new RelayCaps(128, 8, 10_000),
            [
                new(RelayCheckKind.Active, "Inbox requires an active dg session."),
                new(RelayCheckKind.PendingDuplicate),
                new(RelayCheckKind.Cap, "Inbox has too many pending requests from this client; wait for existing work to finish.") { Of = RelayCounter.Requester },
                new(RelayCheckKind.Replay, "Inbox requestId was already used; create a new requestId."),
                new(RelayCheckKind.Cap, "Inbox request capacity reached; finish pending work or start a new session.") { Of = RelayCounter.SessionIds | RelayCounter.Pending },
                new(RelayCheckKind.Burn),
                new(RelayCheckKind.Peers) { Multiple = "Multiple extension peers make the inbox request ambiguous; keep one extension connected to this session." },
                new(RelayCheckKind.Version, "Inbox requires dg extension 1.11.0 or newer; update the extension, reload it, and reconnect this session."),
            ],
            new RelayStrings
            {
                ActiveRequired = "Inbox requires an active dg session.",
                SessionClosed = "Inbox session closed before the extension replied.",
                RequesterDisconnected = "Inbox requester disconnected.",
                ExtensionDisconnected = "Inbox extension disconnected before replying.",
                SendFailed = "Inbox extension request could not be sent; reconnect the extension.",
            },
            false
        );

    public const string StorageFailed = "Inbox configuration storage failed; check daemon health and encryption key access.";

    public const string Timeout = "Inbox extension request timed out; check the authenticated Proton tab and retry with a new requestId.";

    public static string NoPeer(string sessionId) =>
        $"No extension peer on session {sessionId}. Start the session with dg agent start. If no extension is connected, install it with dg install. "
        + "Then open or reload an authenticated Proton Mail tab and retry. Inbox requires dg extension 1.11.0 or newer.";

    public static bool AcceptsVersion(string? version)
    {
        if (version is null || !TryVersion(version, out var major, out var minor))
            return false;
        return major > 1 || (major == 1 && minor >= 11);
    }

    private static bool TryVersion(string text, out double major, out double minor)
    {
        major = minor = 0;
        var at = 0;
        Span<double> parts = stackalloc double[3];
        for (var i = 0; i < 3; i++)
        {
            var start = at;
            while (at < text.Length && char.IsAsciiDigit(text[at]))
                at++;
            var length = at - start;
            if (length == 0 || (length > 1 && text[start] == '0'))
                return false;
            parts[i] = double.Parse(text.AsSpan(start, length), CultureInfo.InvariantCulture);
            if (i < 2)
            {
                if (at >= text.Length || text[at] != '.')
                    return false;
                at++;
            }
        }
        if (at < text.Length && !IsBuild(text.AsSpan(at)))
            return false;
        major = parts[0];
        minor = parts[1];
        return true;
    }

    private static bool IsBuild(ReadOnlySpan<char> rest)
    {
        if (rest.Length < 2 || rest[0] != '+')
            return false;
        var pieceLength = 0;
        foreach (var c in rest[1..])
        {
            if (c == '.')
            {
                if (pieceLength == 0)
                    return false;
                pieceLength = 0;
                continue;
            }
            if (!char.IsAsciiLetterOrDigit(c) && c != '-')
                return false;
            pieceLength++;
        }
        return pieceLength > 0;
    }
}

public static class ProtoRelay
{
    public static RelayFeatureSpec Spec { get; } =
        new(
            RelayFeatureId.Proto,
            new RelayCaps(32, 4, 10_000),
            [
                new(RelayCheckKind.Active, "Prototype --ext requires an active dg session."),
                new(RelayCheckKind.PendingDuplicate) { RefuseOtherRequester = "duplicate requestId" },
                new(RelayCheckKind.Replay, "Prototype requestId was already used on this session; send a new one."),
                new(RelayCheckKind.Cap, "Prototype has too many pending requests from this client; wait for existing work to finish.") { Of = RelayCounter.Requester },
                new(RelayCheckKind.Cap, "Prototype request capacity reached; finish pending work or start a new session.") { Of = RelayCounter.Pending | RelayCounter.SessionIds },
                new(RelayCheckKind.Peers) { Multiple = "Multiple extension peers make the prototype request ambiguous; keep one extension connected to this session." },
                new(RelayCheckKind.Burn),
            ],
            new RelayStrings
            {
                ActiveRequired = "Prototype --ext requires an active dg session.",
                SessionClosed = "Prototype session closed before the extension replied.",
                RequesterDisconnected = "Prototype requester disconnected.",
                ExtensionDisconnected = "Prototype extension disconnected before replying.",
                SendFailed = "Prototype extension request could not be sent; reconnect the extension.",
                RejectedPrefix = "Prototype result could not be delivered: ",
                UnreadableFailAll = "Prototype result exceeded the relay size limit and could not be delivered.",
                StopAfterOversized = true,
            },
            true
        );

    public static string NoPeer(string sessionId) =>
        $"No extension peer on session {sessionId}. Start the session with dg agent start. If no extension is connected, install it with dg install. Then retry.";

    public static double TimeoutMs(RelayCliFacts cli) =>
        cli.TimeoutMs ?? (cli.Phase == "plant" ? ProtoFormat.DefaultPlantTimeoutMs : ProtoFormat.DefaultScrapeTimeoutMs);

    public static string TimeoutText(RelayCliFacts cli, double timeoutMs, string? lastStatus) =>
        !string.IsNullOrEmpty(lastStatus)
            ? $"Prototype {cli.Phase} timed out after {JsText.NumberText(timeoutMs)}ms; last report from the extension: {lastStatus}."
            : $"Prototype {cli.Phase} timed out after {JsText.NumberText(timeoutMs)}ms with no report from the extension. It may not have loaded {ProtoFormat.MarkedUrlForTimeout(cli.MarkedUrl!)} in a paired browser, or it predates this change; rebuild and reload the unpacked extension and retry.";
}

public static class PwExtRelay
{
    public const string Stopped =
        "The person clicked Stop in the browser; pw --ext is off for this dg session. Nothing ran. Next: start a new dg session.";

    public const string PhiConfigUnreadable =
        "The dg daemon could not read config.toml, so it cannot tell which sites are PHI. Fix config.toml, then run the command again.";

    public static readonly string PhiTooMany =
        $"pw --ext takes at most {PhiSites.Max} PHI sites; the configured and requested lists together are longer.";

    public const string StopType = "pw-ext-stop";

    private static readonly HashSet<string> ListedVerbs = new(StringComparer.Ordinal)
    {
        "count",
        "unmask",
        "trusted",
        "pick",
        "dialog",
        "network",
        "storage",
        "fetch",
        "credential",
        "press",
        "webmcp-tools",
        "webmcp-call",
        "dg-site",
    };

    public static RelayFeatureSpec Spec { get; } =
        new(
            RelayFeatureId.PwExt,
            new RelayCaps(16, 2, 10_000),
            [
                new(RelayCheckKind.Active, "pw --ext requires an active dg session."),
                new(RelayCheckKind.Replay, "pw --ext requestId was already used on this session; send a new one."),
                new(RelayCheckKind.Cap, "pw --ext request capacity reached; start a new session.") { Of = RelayCounter.SessionIds },
                new(RelayCheckKind.Cap, "pw --ext has too many pending requests; wait for the open requests to finish.") { Of = RelayCounter.Requester | RelayCounter.Pending },
                new(RelayCheckKind.Peers) { Multiple = "Multiple extension peers make the pw --ext request ambiguous; keep one extension connected to this session." },
                new(RelayCheckKind.Burn),
                new(RelayCheckKind.Version, $"pw --ext requires dg-ai-extension {string.Join('.', PwExtFormat.MinExtensionVersion)} or newer; update the extension, reload it, and reconnect this session."),
                new(RelayCheckKind.Supports),
            ],
            new RelayStrings
            {
                ActiveRequired = "pw --ext requires an active dg session.",
                SessionClosed = "pw --ext session closed before the extension replied.",
                RequesterDisconnected = "pw --ext requester disconnected.",
                ExtensionDisconnected = "pw --ext extension disconnected before replying.",
                SendFailed = "pw --ext request could not be sent; reconnect the extension.",
                Canceled = "pw --ext request canceled.",
                RejectedPrefix = "pw --ext result could not be delivered: ",
                OversizedReason = "it exceeded the relay size limit",
            },
            false
        );

    public static string NoPeer(string sessionId) =>
        $"No extension peer on session {sessionId}. Pair the dg-ai-extension with this session, then retry. Run dg doctor pw for the steps.";

    public static bool AcceptsVersion(string? version) => RelayFeatures.VersionAtLeast(version, PwExtFormat.MinExtensionVersion);

    public static bool Understands(string? version) => RelayFeatures.VersionAtLeast(version, PwExtFormat.StepExtensionVersion);

    public static bool Supports(ConnectionRecord? peer, string? verb)
    {
        if (peer?.PwExtVerbs is { } listed)
        {
            foreach (var name in listed)
            {
                if (string.Equals(name, verb, StringComparison.Ordinal))
                    return true;
            }
            return false;
        }
        return verb is null || !ListedVerbs.Contains(verb);
    }

    public static string SupportRefusal(string? verb) =>
        $"pw --ext {verb} needs a newer dg-ai-extension; update the extension, reload it, and reconnect this session.";

    public static double TimeoutMs(RelayCliFacts cli) => cli.TimeoutMs ?? PwExtFormat.DefaultTimeoutMs;

    public static string TimeoutText(double timeoutMs) =>
        $"pw --ext timed out after {JsText.NumberText(timeoutMs)}ms; the extension was told to cancel it.";
}

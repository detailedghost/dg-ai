using Dg.Daemon.Host;
using Dg.Daemon.Sessions;
using Dg.Daemon.State;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Http;

public static class Guards
{
    private const string PinnedMismatch =
        "refused: Origin does not match the pinned extension origin — if the extension moved (e.g. an unpacked reload from a new path), run `dg daemon origin clear` and reconnect";

    public static DaemonResponse? RequireLoopbackHost(DaemonRequest head, int port) =>
        HostGuard.IsLoopbackHost(head.Header("Host"), port) ? null : HttpAnswers.Refused;

    public static bool HasOwnerCredential(DaemonRequest head, MessageFacts facts)
    {
        var presented = head.Header(CliWire.OwnerTokenHeader) ?? "";
        var expected = facts.OwnerToken?.Reveal() ?? "";
        return presented.Length > 0 && expected.Length > 0 && TokenEquality.Equal(presented, expected);
    }

    public static DaemonResponse? RequireOwnerCredential(DaemonRequest head, MessageFacts facts) =>
        HasOwnerCredential(head, facts) ? null : HttpAnswers.Refuse(401, "refused");

    public static DaemonResponse? RefuseForeignOrigin(DaemonRequest head, MessageFacts facts, bool hasCredential)
    {
        if (head.Header("Origin") is not null && RequireExtensionOrigin(head, facts) is { } refusal)
            return refusal;
        return hasCredential ? null : HttpAnswers.Refuse(403, "refused");
    }

    public static DaemonResponse? RequireExtensionOrigin(DaemonRequest head, MessageFacts facts)
    {
        var origin = head.Header("Origin");
        if (!Origin.IsTrustedExtensionOrigin(origin))
            return HttpAnswers.Refuse(400, "refused: requires the DeeGee extension Origin");
        return facts.PinnedOrigin is { } pinned && pinned != origin ? HttpAnswers.Refuse(400, PinnedMismatch) : null;
    }

    public static DaemonResponse? RequirePinnedExtensionOrigin(DaemonRequest head, MessageFacts facts)
    {
        var origin = head.Header("Origin");
        if (facts.PinnedOrigin is not { } pinned)
            return HttpAnswers.Refuse(400, "refused: no authenticated extension origin is pinned");
        if (origin is null)
            return HttpAnswers.Refuse(403, "refused");
        return !Origin.IsExtensionOrigin(origin) || origin != pinned
            ? HttpAnswers.Refuse(400, "refused: Origin does not match a pinned extension origin")
            : null;
    }

    public static DaemonResponse? RequireLocalOrPinnedOrigin(
        DaemonRequest head,
        MessageFacts facts,
        int port,
        SessionsState sessions
    ) =>
        Origin.ClaimsLocalPage(head, port)
            ? Origin.RequireLocalPageOrigin(head, port, sessions.TokenIsLive)
            : RequirePinnedExtensionOrigin(head, facts);
}

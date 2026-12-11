using Dg.Core.Credentials;

namespace Dg.Daemon.Sessions;

public sealed record LocalSession(string SessionId, string Cwd, string AgentIdentity, string FriendlyName, Secret Token);

public sealed record ProjectedLocalSession(string SessionId, string Cwd, string AgentIdentity, string FriendlyName, Secret? Token);

public sealed record LocalProjection(int Status, IReadOnlyList<ProjectedLocalSession> Sessions);

public static class LocalSessions
{
    public static LocalProjection Project(IReadOnlyList<LocalSession> sessions, string? requestedId)
    {
        ArgumentNullException.ThrowIfNull(sessions);
        if (string.IsNullOrEmpty(requestedId))
        {
            var listing = new List<ProjectedLocalSession>(sessions.Count);
            foreach (var session in sessions)
                listing.Add(new ProjectedLocalSession(session.SessionId, session.Cwd, session.AgentIdentity, session.FriendlyName, null));
            return new LocalProjection(200, listing);
        }
        foreach (var session in sessions)
        {
            if (session.SessionId == requestedId)
                return new LocalProjection(
                    200,
                    [new ProjectedLocalSession(session.SessionId, session.Cwd, session.AgentIdentity, session.FriendlyName, session.Token)]
                );
        }
        return new LocalProjection(404, []);
    }
}

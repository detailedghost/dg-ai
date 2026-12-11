using Dg.Core.Credentials;
using Dg.Daemon.Sessions;

namespace Dg.Daemon.Tests.Sessions;

public sealed class LocalSessionsTests
{
    private const string Token = "fixture-session-token-value";

    private static readonly IReadOnlyList<LocalSession> Sessions =
    [
        new("alpha", "/work/alpha", "claude", "amber-otter", new Secret(Token)),
        new("beta", "/work/beta", "reviewer", "teal-fox", new Secret("fixture-other-token-value")),
    ];

    [Fact]
    public void Project_NoSessionNamed_ListsEverySessionWithoutAnyToken()
    {
        var projected = LocalSessions.Project(Sessions, null);

        Assert.Equal(200, projected.Status);
        Assert.Equal(["alpha", "beta"], projected.Sessions.Select(session => session.SessionId));
        Assert.All(projected.Sessions, session => Assert.Null(session.Token));
        Assert.DoesNotContain(Token, projected.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void Project_EmptyQuery_IsAListing()
    {
        var projected = LocalSessions.Project(Sessions, "");

        Assert.Equal(2, projected.Sessions.Count);
        Assert.All(projected.Sessions, session => Assert.Null(session.Token));
    }

    [Fact]
    public void Project_NamedSession_ReturnsThatOneWithItsToken()
    {
        var projected = LocalSessions.Project(Sessions, "beta");

        Assert.Equal(200, projected.Status);
        var only = Assert.Single(projected.Sessions);
        Assert.Equal("beta", only.SessionId);
        Assert.True(only.Token!.FixedTimeEquals(new Secret("fixture-other-token-value")));
    }

    [Fact]
    public void Project_UnknownSession_Gives404AndNothing()
    {
        var projected = LocalSessions.Project(Sessions, "missing");

        Assert.Equal(404, projected.Status);
        Assert.Empty(projected.Sessions);
    }
}

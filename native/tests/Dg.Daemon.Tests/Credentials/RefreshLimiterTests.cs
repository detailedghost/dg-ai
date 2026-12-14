using Dg.Daemon.Jobs;
using Dg.Daemon.Tests.Jobs;

namespace Dg.Daemon.Tests.Credentials;

public sealed class RefreshLimiterTests
{
    public static TheoryData<string> LimiterRows => JobFixtures.Names("refresh", "limiter");

    [Theory]
    [MemberData(nameof(LimiterRows))]
    public void Claim_FixtureScenario_GivesTheBunRetryAfterAndSizeAtEveryStep(string rowName)
    {
        var row = JobFixtures.Row("refresh", rowName);
        Assert.Equal(RefreshLimiter.WindowMs, row.Long("windowMs"));
        var limiter = RefreshLimiter.Empty;
        var expected = row.List("expect");
        var steps = row.List("steps");

        for (var index = 0; index < steps.Count; index++)
        {
            var step = steps[index];
            if (step.Text("op") == "release")
                limiter = limiter.Release(step.Text("name"));
            else
            {
                var claim = limiter.Claim(step.Text("name"), step.Long("now"));
                limiter = claim.Limiter;
                Assert.Equal(expected[index].LongOrNull("retryAfter"), (long?)claim.RetryAfterSeconds);
            }
            Assert.Equal(expected[index].Long("size"), limiter.Size);
        }
    }
}

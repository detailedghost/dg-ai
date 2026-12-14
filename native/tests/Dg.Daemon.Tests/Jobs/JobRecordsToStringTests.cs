using Dg.Core.Credentials;
using Dg.Daemon.Jobs;
using Dg.Daemon.Services;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Jobs;

public sealed class JobRecordsToStringTests
{
    private const string Leak = "hunter2-credential-text";

    [Fact]
    public void RecordJobRun_ToString_PrintsNeitherTheErrorNorTheStderr()
    {
        var effect = new RecordJobRun("job-1", TestStates.Epoch, 1, $"failed with {Leak}", $"stderr {Leak}");

        Assert.DoesNotContain(Leak, effect.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void JobRunFinished_ToString_PrintsNoOutputAndNoStartError()
    {
        var message = new JobRunFinished("job-1", 3, $"out {Leak}", 1, false, false) { FailureReason = $"failed to start: {Leak}" };

        Assert.DoesNotContain(Leak, message.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void ServiceStartFailed_ToString_PrintsNoReason()
    {
        Assert.DoesNotContain(Leak, new ServiceStartFailed("svc", 1, $"cannot read {Leak}").ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void SecretFetchResult_ToString_PrintsNoValueAndNoDetail()
    {
        var result = SecretFetchResult.Success(new Secret(Leak));

        Assert.DoesNotContain(Leak, result.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void JobEnvironmentResult_ToString_PrintsNoVariable()
    {
        var result = JobLauncher.BuildEnvironment(
            JobEntries.WithCredentialEnv(JobEntries.Continuous(), ("API_KEY", "k")),
            new JobLaunchInputs
            {
                DaemonEnvironment = new Dictionary<string, string?> { ["PATH"] = "/bin" },
                DaemonUrl = "http://127.0.0.1:1",
                GrantsDir = "/g",
                JobStateRoot = "/j",
                ReadCredential = _ => Leak,
            }
        );

        Assert.DoesNotContain(Leak, result.ToString(), StringComparison.Ordinal);
    }
}

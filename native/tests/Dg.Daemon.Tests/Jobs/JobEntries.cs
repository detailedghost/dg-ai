using System.Collections.Immutable;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

internal static class JobEntries
{
    public static JobEntry Continuous(string name = "svc", string cwd = "/tmp", string? grant = null, string? envFile = null, string[]? passEnv = null) =>
        new()
        {
            Name = name,
            Mode = "continuous",
            Argv = ["/bin/sh", "-c", "exit 0"],
            Cwd = cwd,
            Enabled = true,
            Credentials = [],
            EnvFile = envFile,
            PassEnv = [.. passEnv ?? []],
            StopTimeoutMs = 5_000,
            Grant = grant,
            CredentialEnv = [],
        };

    public static JobEntry Scheduled(string name = "nightly", string? schedule = null, string? every = null, bool feed = false, string? notify = null) =>
        Continuous(name) with
        {
            Mode = "scheduled",
            Schedule = schedule,
            Every = every,
            Feed = feed,
            Notify = notify,
        };

    public static JobEntry WithCredentialEnv(JobEntry entry, params (string Variable, string Name)[] bindings) =>
        entry with
        {
            Grant = entry.Grant ?? "github.com",
            CredentialEnv = [.. bindings.Select(binding => new KeyValuePair<string, string>(binding.Variable, binding.Name))],
        };
}

using System.Collections.Immutable;
using Dg.Core.Daemon;
using Dg.Daemon.Commands.Cli;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Commands;

/// <summary>Port of addVerb of commands/jobs.ts; a positional file, folder or git source stays in dg-core.</summary>
public static class JobAddVerb
{
    private const string Prefix = "job add";

    public static bool Native(JobHost host, CliResult.Matched parsed)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(parsed);
        return !HasPositionalSource(parsed) && host.StoreAvailable();
    }

    /// <summary>True when exactly one argument stands before the bare --, as positionalSource reads it.</summary>
    public static bool HasPositionalSource(CliResult.Matched parsed)
    {
        ArgumentNullException.ThrowIfNull(parsed);
        var afterDash = parsed.DashDashIndex < 0 ? 0 : parsed.RawArgs.Count - parsed.DashDashIndex - 1;
        return parsed.Arguments.Count - afterDash == 1;
    }

    public static async Task RunAsync(JobHost host, CliResult.Matched parsed, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(parsed);
        var flags = EntryFlags.Of(parsed);
        var argv = parsed.Arguments;
        var name = flags.Name ?? throw Stop("--name is required");
        JobEntryFlags.AssertOneMode(flags, Prefix);
        if (!JobNames.IsJobName(name))
            throw Stop($"\"--name\" {JobConfig.JobNameRule}");
        var parts = JobEntryFlags.CheckEntryFlags(flags, Prefix);
        if (argv.Count == 0)
            throw Stop("no command given — put it after a bare --");
        if (flags.Cwd is null)
            throw Stop("--cwd is required");
        var cwd = Path.GetFullPath(flags.Cwd);
        if (!Directory.Exists(cwd))
            throw Stop($"--cwd: no such directory: {flags.Cwd}");
        IReadOnlyList<string> command = argv;
        if (flags.Continuous)
            command = [JobSupport.ResolveExecutable(host, argv[0], "job add:"), .. argv.Skip(1)];
        var credentials = flags.Credential is null ? null : JobEntryFlags.CredentialListFor(flags.Credential, name);
        var entry = JobEntryFlags.EntryFromFlags(flags, parts, command, cwd, credentials);
        if (JobConfig.ParseJobEntry(name, entry, host.Now, host.Zone) is RejectedJob rejected)
            throw Stop(rejected.Error);
        if (File.Exists(host.Paths.DaemonConfigPath) || flags.Continuous)
            await JobSupport.EnsureMigratedAsync(host, ct).ConfigureAwait(false);
        if (!flags.Continuous)
        {
            RefuseTakenPrefix(host, JobSupport.ReadTable(host), name);
            await JobScheduled
                .AddAsync(
                    host,
                    new ScheduledInput(name, [.. argv], cwd)
                    {
                        Every = flags.Every,
                        Schedule = parts.CronText,
                        Notify = flags.Notify,
                        Enabled = false,
                        Feed = flags.Feed,
                        TimeoutMs = parts.TimeoutMs,
                        EnvFile = flags.EnvFile is null ? null : Path.GetFullPath(flags.EnvFile),
                        PassEnv = parts.Names,
                        Credentials = credentials,
                    },
                    ct
                )
                .ConfigureAwait(false);
            Added(host, name);
            return;
        }
        if (JobScheduled.Find(host, name) is not null)
            throw JobScheduled.Exists(name);
        await JobSupport
            .WithConfigLockAsync(
                host,
                () =>
                {
                    var config = JobSupport.ReadTable(host);
                    JobSupport.RequireMigrated(config);
                    if (JobSupport.IsInTable(config, name))
                        throw JobScheduled.Exists(name);
                    RefuseTakenPrefix(host, config, name);
                    JobSupport.WriteEntry(host, name, entry);
                    return ValueTask.FromResult(0);
                },
                ct
            )
            .ConfigureAwait(false);
        Added(host, name);
    }

    private static void Added(JobHost host, string name)
    {
        host.Say($"added job \"{name}\"");
        host.Say($"next: dg job enable {name}");
    }

    private static void RefuseTakenPrefix(JobHost host, Core.Json.JsValue config, string name)
    {
        if (JobSupport.IsInTable(config, name))
            return;
        var sources = JobSupport.Guard(() => JobSources.ReadNamedSources(JobSourceRecords.PathsOf(host)));
        JobEntryFlags.AssertPrefixFree(name, config, sources.Keys, "job add:");
    }

    private static DaemonCliException Stop(string message) => new($"{Prefix}: {message}");
}

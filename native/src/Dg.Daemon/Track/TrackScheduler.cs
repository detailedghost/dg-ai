using System.Collections.Immutable;
using Dg.Core.Daemon;
using Dg.Core.Files;
using Dg.Core.Json;
using Dg.Core.Output;
using Dg.Daemon.Commands;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Track;

public sealed record TrackJobSpec(
    string Name,
    string Every,
    string Notify,
    string Cwd,
    ImmutableArray<string> Argv,
    bool Enabled = false
);

public sealed record TrackJobOutcome(bool Ok, string? Detail)
{
    public static TrackJobOutcome Done() => new(true, null);

    public static TrackJobOutcome Failed(string detail) => new(false, detail);
}

public interface ITrackScheduler
{
    Task<TrackJobOutcome> AddAsync(TrackJobSpec spec, CancellationToken cancellationToken);

    Task<TrackJobOutcome> RemoveAsync(string name, CancellationToken cancellationToken);

    /// <summary>True or false when the job exists. Null when it does not.</summary>
    Task<bool?> ReadEnabledAsync(string name, CancellationToken cancellationToken);
}

/// <summary>
/// Writes a <c>feed: true</c> job into the daemon config. A new job is disabled.
/// A rewrite keeps the existing <c>enabled</c> value. It does not start the daemon.
/// </summary>
public sealed class DaemonTrackScheduler : ITrackScheduler
{
    private readonly Func<JobHost> _host;

    public DaemonTrackScheduler(Func<JobHost> host)
    {
        ArgumentNullException.ThrowIfNull(host);
        _host = host;
    }

    public DaemonTrackScheduler(
        IReadOnlyDictionary<string, string?> env,
        OutputWriter output,
        OutputWriter error
    )
        : this(() => JobHost.System(LifecycleVerbs.System(env, output, error))) { }

    public Task<TrackJobOutcome> AddAsync(TrackJobSpec spec, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(spec);
        return UseAsync(
            async jobs =>
            {
                if (spec.Argv.Length == 0)
                    return TrackJobOutcome.Failed("the job has no command");
                if (!Directory.Exists(spec.Cwd))
                    return TrackJobOutcome.Failed($"no such directory: {spec.Cwd}");
                var config = JobSupport.ReadTable(jobs);
                if (!JobSupport.IsMigrated(config))
                    return TrackJobOutcome.Failed(JobSupport.NotMigrated);
                var entry = Entry(spec);
                if (
                    JobConfig.ParseJobEntry(spec.Name, entry, jobs.Now, jobs.Zone)
                    is RejectedJob rejected
                )
                    return TrackJobOutcome.Failed(rejected.Error);
                JobSupport.ResolveExecutable(jobs, spec.Argv[0], "dg track:");
                PrivateFile.EnsureDirectory(Path.GetDirectoryName(jobs.Paths.DaemonConfigPath)!);
                await WriteAsync(jobs, spec.Name, entry, cancellationToken).ConfigureAwait(false);
                return TrackJobOutcome.Done();
            },
            cancellationToken
        );
    }

    public Task<TrackJobOutcome> RemoveAsync(string name, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(name);
        return UseAsync(
            async jobs =>
            {
                var config = JobSupport.ReadTable(jobs);
                if (!JobSupport.IsMigrated(config))
                    return TrackJobOutcome.Failed(JobSupport.NotMigrated);
                if (!JobSupport.IsInTable(config, name))
                    return TrackJobOutcome.Done();
                PrivateFile.EnsureDirectory(Path.GetDirectoryName(jobs.Paths.DaemonConfigPath)!);
                await WriteAsync(jobs, name, null, cancellationToken).ConfigureAwait(false);
                return TrackJobOutcome.Done();
            },
            cancellationToken
        );
    }

    public Task<bool?> ReadEnabledAsync(string name, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(name);
        cancellationToken.ThrowIfCancellationRequested();
        try
        {
            var jobs = _host();
            if (!jobs.StoreAvailable())
                throw new TrackStateException("the daemon store is unavailable");
            var config = JobSupport.ReadTable(jobs);
            if (
                !config.TryGetProperty(JobConfig.JobsConfigKey, out var table)
                || table is null
                || !table.TryGetProperty(name, out var entry)
                || entry is null
            )
                return Task.FromResult<bool?>(null);
            var enabled =
                entry.TryGetProperty("enabled", out var flag)
                && flag is { Kind: JsKind.Boolean }
                && flag.AsBoolean();
            return Task.FromResult<bool?>(enabled);
        }
        catch (Exception ex)
            when (ex is DaemonCliException or IOException or UnauthorizedAccessException)
        {
            throw new TrackStateException(ex.Message);
        }
    }

    private async Task<TrackJobOutcome> UseAsync(
        Func<JobHost, Task<TrackJobOutcome>> body,
        CancellationToken cancellationToken
    )
    {
        try
        {
            var jobs = _host();
            if (!jobs.StoreAvailable())
                return TrackJobOutcome.Failed("the daemon store is unavailable");
            return await body(jobs).ConfigureAwait(false);
        }
        catch (DaemonCliException ex)
        {
            return TrackJobOutcome.Failed(ex.Message);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return TrackJobOutcome.Failed(ex.Message);
        }
    }

    private static async Task WriteAsync(
        JobHost jobs,
        string name,
        JsValue? entry,
        CancellationToken cancellationToken
    )
    {
        await JobSupport
            .WithConfigLockAsync(
                jobs,
                () =>
                {
                    var config = JobSupport.ReadTable(jobs);
                    if (!JobSupport.IsMigrated(config))
                        throw new DaemonCliException(JobSupport.NotMigrated);
                    if (entry is not null && JobSupport.IsInTable(config, name))
                        throw new DaemonCliException($"a job named \"{name}\" already exists");
                    if (entry is not null || JobSupport.IsInTable(config, name))
                        JobSupport.WriteEntry(jobs, name, entry);
                    return ValueTask.FromResult(0);
                },
                cancellationToken
            )
            .ConfigureAwait(false);
    }

    private static JsValue Entry(TrackJobSpec spec)
    {
        var properties = new List<KeyValuePair<string, JsValue>>
        {
            new("argv", JsRecords.Strings(spec.Argv)),
            new("cwd", JsRecords.String(spec.Cwd)),
            new("every", JsRecords.String(spec.Every)),
            new("feed", JsValue.True),
            new("notify", JsRecords.String(spec.Notify)),
            new("enabled", spec.Enabled ? JsValue.True : JsValue.False),
        };
        return JsRecords.Object(properties);
    }
}

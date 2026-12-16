using Dg.Core.Abstractions;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Commands.Cli;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Commands;

/// <summary>Port of registerJobCommands of commands/jobs.ts.</summary>
public static class JobVerbs
{
    public static DaemonCliException NotFound(string name) => new($"no job named \"{name}\"");

    public static void Register(Dictionary<string, IVerbHandler> handlers, Func<JobHost> host)
    {
        ArgumentNullException.ThrowIfNull(handlers);
        ArgumentNullException.ThrowIfNull(host);
        handlers["job add"] = new Verb(host, JobAddVerb.Native, JobAddVerb.RunAsync);
        handlers["job list"] = new Verb(host, NeedsStore, (h, p, ct) => JobListVerb.RunAsync(h, null, EntryFlags.Flag(p, "json"), ct));
        handlers["job status"] = new Verb(
            host,
            NeedsStore,
            (h, p, ct) => JobListVerb.RunAsync(h, p.Arguments.Count > 0 ? p.Arguments[0] : null, EntryFlags.Flag(p, "json"), ct)
        );
        handlers["job enable"] = new Verb(host, JobStateVerbs.EnableNative, JobStateVerbs.EnableAsync);
        handlers["job setup"] = new Verb(
            host,
            Always,
            (h, p, ct) => Job.Setup.RunSetupAsync(h, p.Arguments[0], EntryFlags.Flag(p, "refresh"), EntryFlags.Flag(p, "rotateToken"), ct)
        );
        handlers["job disable"] = new Verb(host, Always, (h, p, ct) => JobStateVerbs.DisableAsync(h, p.Arguments[0], ct));
        handlers["job start"] = new Verb(host, NeedsStore, (h, p, ct) => JobStateVerbs.StartAsync(h, p.Arguments[0], ct));
        handlers["job stop"] = new Verb(host, Always, (h, p, ct) => JobStateVerbs.StopAsync(h, p.Arguments[0], ct));
        handlers["job restart"] = new Verb(host, Always, (h, p, ct) => JobStateVerbs.RestartAsync(h, p.Arguments[0], ct));
        handlers["job remove"] = new Verb(host, NeedsStore, (h, p, ct) => JobStateVerbs.RemoveAsync(h, p.Arguments[0], ct));
        handlers["job update"] = new Verb(host, JobUpdateVerb.Native, JobUpdateVerb.RunAsync);
        handlers["job logs"] = new Verb(host, Always, JobLogsVerb.RunAsync);
    }

    private static bool Always(JobHost host, CliResult.Matched parsed) => true;

    private static bool NeedsStore(JobHost host, CliResult.Matched parsed) => host.StoreAvailable();

    /// <summary>Port of the preAction hook homeLine.</summary>
    public static async Task<string> HomeLineAsync(JobHost host, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        var home = host.Lifecycle.EnvValue("DG_HOME") ?? "default";
        var daemon = "not running";
        try
        {
            if (await JobSupport.FindLiveAsync(host, ct).ConfigureAwait(false) is { } live)
                daemon = $"http://127.0.0.1:{Http.JsNumberText.Of(live.Port)}";
        }
        catch (Exception failure) when (failure is not OutOfMemoryException and not OperationCanceledException)
        {
            daemon = "not running";
        }
        return $"dg home: {home}; daemon: {daemon}";
    }

    /// <summary>A pre-output check that never throws: a read that fails here fails again after the home line.</summary>
    public static bool Tolerant(Func<bool> check)
    {
        ArgumentNullException.ThrowIfNull(check);
        try
        {
            return check();
        }
        catch (Exception failure) when (failure is not OutOfMemoryException)
        {
            return true;
        }
    }

    public static bool IsActive(IReadOnlyDictionary<string, string>? states, string name) =>
        states is not null && states.TryGetValue(name, out var state) && JobSupport.IsActive(state);

    public static JsValue? TableEntryOrNull(JsValue config, string name)
    {
        ArgumentNullException.ThrowIfNull(config);
        JsValue? entry = null;
        return config.TryGetProperty(JobConfig.JobsConfigKey, out var table) && JsRecords.IsRecord(table) && table!.TryGetProperty(name, out entry) ? entry : null;
    }

    private sealed class Verb(
        Func<JobHost> host,
        Func<JobHost, CliResult.Matched, bool> native,
        Func<JobHost, CliResult.Matched, CancellationToken, Task> run
    ) : IVerbHandler
    {
        public async ValueTask<int> RunAsync(CliResult.Matched parsed, CancellationToken ct)
        {
            var jobs = host();
            if (!native(jobs, parsed))
                return ExitCodes.NotNative;
            jobs.Warn(await HomeLineAsync(jobs, ct).ConfigureAwait(false));
            await run(jobs, parsed, ct).ConfigureAwait(false);
            return 0;
        }
    }
}

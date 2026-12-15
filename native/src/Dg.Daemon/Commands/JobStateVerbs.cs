using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Autostart;
using Dg.Daemon.Commands.Cli;
using Dg.Daemon.Config;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Commands;

/// <summary>Port of the enable, disable, start, stop, restart and remove verbs of commands/jobs.ts.</summary>
public static class JobStateVerbs
{
    private const string LoginQuestion = "Start dg at login, so this job runs after a restart of the machine? [Y/n]";
    private const string LoginHint = "hint: dg does not start at login — run dg autostart install";

    private enum Kind
    {
        Table,
        Scheduled,
    }

    private static async Task<Kind> LocateAsync(JobHost host, string name, bool migrate, bool scheduled, CancellationToken ct)
    {
        bool InTable() => JobSupport.IsInTable(JobSupport.ReadTable(host), name);
        Kind KindOfEntry() =>
            JobListVerb.ModeOf(JobVerbs.TableEntryOrNull(JobSupport.ReadTable(host), name)) is "every" or "schedule" ? Kind.Scheduled : Kind.Table;
        if (InTable())
        {
            if (migrate)
                await JobSupport.EnsureMigratedAsync(host, ct).ConfigureAwait(false);
            return KindOfEntry();
        }
        if (scheduled && JobScheduled.Find(host, name) is not null)
            return Kind.Scheduled;
        if (migrate && File.Exists(host.Paths.DaemonConfigPath))
        {
            await JobSupport.EnsureMigratedAsync(host, ct).ConfigureAwait(false);
            if (InTable())
                return KindOfEntry();
        }
        throw JobVerbs.NotFound(name);
    }

    private static JsValue TableEntry(JobHost host, JsValue config, string name)
    {
        if (!JobSupport.IsInTable(config, name))
            throw JobVerbs.NotFound(name);
        var entry = JobVerbs.TableEntryOrNull(config, name);
        return JsRecords.IsRecord(entry) ? entry! : throw new DaemonCliException($"job \"{name}\" in {host.Paths.DaemonConfigPath} is not an object");
    }

    public static async Task StartAsync(JobHost host, string name, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        if (await LocateAsync(host, name, migrate: false, scheduled: true, ct).ConfigureAwait(false) == Kind.Scheduled)
        {
            host.Say(await JobScheduled.RunNowAsync(host, name, ct).ConfigureAwait(false));
            return;
        }
        host.Say(JobSupport.FormatStatus(await JobSupport.CallJobRouteAsync(host, JobSupport.JobPath(name, "start"), "POST", ct).ConfigureAwait(false)));
    }

    public static async Task StopAsync(JobHost host, string name, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        await LocateAsync(host, name, migrate: false, scheduled: false, ct).ConfigureAwait(false);
        host.Say(JobSupport.FormatStatus(await JobSupport.CallJobRouteAsync(host, JobSupport.JobPath(name, "stop"), "POST", ct).ConfigureAwait(false)));
    }

    public static async Task RestartAsync(JobHost host, string name, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        await LocateAsync(host, name, migrate: false, scheduled: false, ct).ConfigureAwait(false);
        await JobSupport.CallJobRouteAsync(host, JobSupport.JobPath(name, "stop"), "POST", ct).ConfigureAwait(false);
        host.Say(JobSupport.FormatStatus(await JobSupport.CallJobRouteAsync(host, JobSupport.JobPath(name, "start"), "POST", ct).ConfigureAwait(false)));
    }

    /// <summary>The credential branch of job enable runs the setup wizard, which stays in dg-core.</summary>
    public static bool EnableNative(JobHost host, CliResult.Matched parsed)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(parsed);
        var setup = EntryFlags.Value(parsed, "setup");
        if (setup is not null && setup.TrimStart().StartsWith('{'))
            return true;
        return JobVerbs.Tolerant(() => ListedCredentials(host, parsed.Arguments[0]) == 0);
    }

    private static int ListedCredentials(JobHost host, string name)
    {
        if (!File.Exists(host.Paths.DaemonConfigPath))
            return 0;
        var config = JobSupport.ReadTable(host);
        if (!JobSupport.IsInTable(config, name))
            return 0;
        var entry = JobVerbs.TableEntryOrNull(config, name);
        if (!JsRecords.IsRecord(entry) || !entry!.TryGetProperty("credentials", out var listed) || listed!.Kind != JsKind.Array)
            return 0;
        var count = 0;
        foreach (var item in listed.Items)
        {
            if (item.Kind == JsKind.String)
                count++;
        }
        return count;
    }

    public static async Task EnableAsync(JobHost host, CliResult.Matched parsed, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(parsed);
        var name = parsed.Arguments[0];
        var setup = EntryFlags.Value(parsed, "setup");
        if (setup is not null && setup.TrimStart().StartsWith('{'))
            throw new DaemonCliException("--setup takes a file path or -");
        if (ListedCredentials(host, name) > 0)
            throw new DaemonCliException($"job enable: job \"{name}\" lists credentials; run it with dg-core");
        await LocateAsync(host, name, migrate: true, scheduled: false, ct).ConfigureAwait(false);
        if (setup is not null)
            throw new DaemonCliException($"job enable: job \"{name}\" lists no credential, so --setup has nothing to answer");
        await JobSupport.AssertDaemonAnswersAsync(host, name, ct).ConfigureAwait(false);
        await JobSupport
            .WithConfigLockAsync(
                host,
                () =>
                {
                    var config = JobSupport.ReadTable(host);
                    JobSupport.RequireMigrated(config);
                    var entry = TableEntry(host, config, name);
                    if (!(entry.TryGetProperty("enabled", out var enabled) && enabled is { Kind: JsKind.Boolean } && enabled.AsBoolean()))
                        JobSupport.WriteEntry(host, name, JsRecords.Object([.. entry.Properties, new("enabled", JsValue.True)]));
                    return ValueTask.FromResult(0);
                },
                ct
            )
            .ConfigureAwait(false);
        host.Say($"enabled job \"{name}\"");
        await OfferLoginUnitAsync(host, ct).ConfigureAwait(false);
        await StartAndReportAsync(host, name, ct).ConfigureAwait(false);
    }

    private static async Task OfferLoginUnitAsync(JobHost host, CancellationToken ct)
    {
        if (LoginUnit.Manages(host.Lifecycle) is not null)
            return;
        if (!host.IsTerminal())
        {
            host.Warn(LoginHint);
            return;
        }
        var config = ConfigStore.ReadTolerant(host.Paths.DaemonConfigPath);
        if (config.TryGetProperty("loginUnitAsked", out var asked) && asked is { Kind: JsKind.Boolean } && asked.AsBoolean())
            return;
        var line = await host.ReadLine($"{LoginQuestion} ", ct).ConfigureAwait(false);
        var answer = line?.Trim().ToLowerInvariant();
        if (answer is not null && (answer.Length == 0 || answer.StartsWith('y')))
        {
            try
            {
                var outcome = await AutostartVerb.InstallAsync(host.Lifecycle, ct).ConfigureAwait(false);
                var kind = outcome switch
                {
                    AutostartOutcome.Installed installed => AutostartKinds.Name(installed.Kind),
                    _ => "unmanaged",
                };
                host.Say($"autostart installed ({kind}): dg daemon starts at login");
            }
            catch (Exception failure) when (failure is not OutOfMemoryException and not OperationCanceledException)
            {
                host.Warn($"warning: {ErrorText.Describe(failure)}");
                return;
            }
        }
        try
        {
            ConfigStore.Write(host.Paths.DaemonConfigPath, new Dictionary<string, JsValue?>(StringComparer.Ordinal) { ["loginUnitAsked"] = JsValue.True });
        }
        catch (Exception failure) when (failure is not OutOfMemoryException)
        {
            host.Warn($"warning: could not record the answer: {ErrorText.Describe(failure)}");
        }
    }

    private static async Task StartAndReportAsync(JobHost host, string name, CancellationToken ct)
    {
        if (await JobSupport.FindLiveAsync(host, ct).ConfigureAwait(false) is null)
        {
            try
            {
                await StartVerb.StartAsync(host.Lifecycle, ct).ConfigureAwait(false);
            }
            catch (Exception failure) when (failure is not DaemonCliException and not OutOfMemoryException and not OperationCanceledException)
            {
                throw new DaemonCliException(ErrorText.Describe(failure));
            }
        }
        var status = await RowOfAsync(host, name, ct).ConfigureAwait(false);
        if (status is not null && JobSupport.Text(status, "state") == "stopped")
        {
            try
            {
                status = await JobSupport.CallJobRouteAsync(host, JobSupport.JobPath(name, "start"), "POST", ct).ConfigureAwait(false);
            }
            catch (DaemonCallException failure) when (failure.Status == 409)
            {
                status = await RowOfAsync(host, name, ct).ConfigureAwait(false);
            }
        }
        if (status is null)
            throw new DaemonCliException($"job \"{name}\" is not loaded by the daemon — see the daemon log");
        host.Say(JobSupport.FormatStatus(status));
    }

    private static async Task<JsValue?> RowOfAsync(JobHost host, string name, CancellationToken ct)
    {
        foreach (var row in await JobSupport.LiveJobRowsAsync(host, ct).ConfigureAwait(false) ?? [])
        {
            if (JobSupport.Text(row, "label") == name)
                return row;
        }
        return null;
    }

    public static async Task DisableAsync(JobHost host, string name, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        var kind = await LocateAsync(host, name, migrate: true, scheduled: false, ct).ConfigureAwait(false);
        var live = await JobSupport.AssertDaemonAnswersAsync(host, name, ct).ConfigureAwait(false);
        if (kind == Kind.Scheduled)
        {
            await JobScheduled.SetEnabledAsync(host, name, false, ct).ConfigureAwait(false);
        }
        else
        {
            await JobSupport
                .WithConfigLockAsync(
                    host,
                    () =>
                    {
                        var config = JobSupport.ReadTable(host);
                        JobSupport.RequireMigrated(config);
                        var entry = TableEntry(host, config, name);
                        if (entry.TryGetProperty("enabled", out _))
                        {
                            var rest = new List<KeyValuePair<string, JsValue>>();
                            foreach (var property in entry.Properties)
                            {
                                if (property.Key != "enabled")
                                    rest.Add(property);
                            }
                            JobSupport.WriteEntry(host, name, JsRecords.Object(rest));
                        }
                        return ValueTask.FromResult(0);
                    },
                    ct
                )
                .ConfigureAwait(false);
        }
        host.Say($"disabled job \"{name}\"");
        if (live is null)
            return;
        if (JobVerbs.IsActive(await JobSupport.LiveJobStatesAsync(host, ct).ConfigureAwait(false), name))
            host.Say(JobSupport.FormatStatus(await JobSupport.CallJobRouteAsync(host, JobSupport.JobPath(name, "stop"), "POST", ct).ConfigureAwait(false)));
    }

    public static async Task RemoveAsync(JobHost host, string name, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        var found = JobSourceRecords.RecordOf(host, name);
        var kind = Kind.Table;
        if (found is not null)
        {
            if (File.Exists(host.Paths.DaemonConfigPath))
                await JobSupport.EnsureMigratedAsync(host, ct).ConfigureAwait(false);
        }
        else
        {
            kind = await LocateAsync(host, name, migrate: true, scheduled: true, ct).ConfigureAwait(false);
        }
        var live = await JobSupport.AssertDaemonAnswersAsync(host, name, ct).ConfigureAwait(false);
        if (live is not null)
        {
            var states = await JobSupport.LiveJobStatesAsync(host, ct).ConfigureAwait(false);
            if (states is not null && states.TryGetValue(name, out var state) && JobSupport.IsActive(state))
                throw new DaemonCliException($"job \"{name}\" is {state} — stop it first with dg job stop {name}");
        }
        if (kind == Kind.Scheduled)
        {
            await JobSupport
                .WithConfigLockAsync(
                    host,
                    () =>
                    {
                        DropRecord(host, name);
                        return ValueTask.FromResult(0);
                    },
                    ct
                )
                .ConfigureAwait(false);
            await JobScheduled.RemoveAsync(host, name, ct).ConfigureAwait(false);
            host.Say($"removed job \"{name}\"");
            return;
        }
        var listsCredentials = await JobSupport
            .WithConfigLockAsync(
                host,
                () =>
                {
                    var config = JobSupport.ReadTable(host);
                    JobSupport.RequireMigrated(config);
                    if (found is null && !JobSupport.IsInTable(config, name))
                        throw JobVerbs.NotFound(name);
                    JobSupport.AssertNoLiveInstance(host, name);
                    var lists = false;
                    if (JobSupport.IsInTable(config, name))
                    {
                        var entry = TableEntry(host, config, name);
                        lists = entry.TryGetProperty("credentials", out var credentials) && credentials is { Kind: JsKind.Array, Items.Count: > 0 };
                        JobSupport.WriteEntry(host, name, null);
                    }
                    DropRecord(host, name);
                    return ValueTask.FromResult(lists);
                },
                ct
            )
            .ConfigureAwait(false);
        host.Say($"removed job \"{name}\"");
        if (found is null)
        {
            if (listsCredentials)
                host.Say($"kept credentials below {name}/");
            return;
        }
        host.Say($"kept state: {StateDirText(host, name)}");
        if (listsCredentials)
            host.Say($"kept credentials below {found.Source}/");
    }

    private static string StateDirText(JobHost host, string name)
    {
        try
        {
            return JobNames.JobStateDir(host.Paths.JobStateRoot, name);
        }
        catch (ArgumentException)
        {
            return "null";
        }
    }

    private static void DropRecord(JobHost host, string name)
    {
        if (!File.Exists(host.Paths.JobSourcesPath))
            return;
        JobSupport.Guard(() => JobSourceRecords.RemoveJob(host, name));
    }
}

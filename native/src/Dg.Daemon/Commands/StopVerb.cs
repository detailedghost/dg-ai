using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Autostart;
using Dg.Daemon.Errors;
using Dg.Daemon.Http;
using Dg.Daemon.Serve;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Commands;

public abstract record StopOutcome
{
    private StopOutcome() { }

    public sealed record NoDaemon : StopOutcome;

    public sealed record Stopped(double Pid, bool Forced) : StopOutcome;
}

/// <summary>Port of commands/stop.ts.</summary>
public static class StopVerb
{
    private const string JobsPath = "/jobs";
    private const string DaemonDoesNotAnswer = "the daemon does not answer";

    public static async ValueTask<int> RunAsync(LifecycleHost host, bool force, CancellationToken ct)
    {
        await StopAsync(host, force, ct).ConfigureAwait(false);
        return 0;
    }

    public static async ValueTask<int> RestartAsync(LifecycleHost host, bool force, CancellationToken ct)
    {
        await StopAsync(host, force, ct).ConfigureAwait(false);
        var outcome = await StartVerb.StartAsync(host, ct).ConfigureAwait(false);
        host.Say(StartVerb.StartedLine(outcome));
        return 0;
    }

    public static async Task<StopOutcome> StopAsync(LifecycleHost host, bool force, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        var resolved = await DaemonResolver.ResolveLiveAsync(host.Paths, host.Control, host.Output, LoopbackHttp.Shared, ct).ConfigureAwait(false);
        if (resolved is null)
            return new StopOutcome.NoDaemon();
        var handle = resolved.Handle;
        if (!ProcessSignals.IsSignalablePid(handle.Pid))
            throw new DaemonCliException(
                $"the pid file names pid {JsNumberText.Of(handle.Pid)}, which is not a daemon pid; nothing was signaled \u2014 remove {host.Paths.PidPath}"
            );
        if (!resolved.Live)
            return await StopSilentAsync(host, handle, force, ct).ConfigureAwait(false);
        if (force || host.Platform == "win32")
            return await ForceStopAsync(host, handle, null, ct).ConfigureAwait(false);
        return await RegularStopAsync(host, handle, ct).ConfigureAwait(false);
    }

    private static async Task<StopOutcome> StopSilentAsync(LifecycleHost host, DaemonHandle handle, bool force, CancellationToken ct)
    {
        var pid = Pid(handle);
        if (!force)
            throw new DaemonCliException($"dg daemon (pid {pid}) does not answer \u2014 run dg daemon stop --force");
        if (host.Identify(pid, host.Paths.PidPath) != DaemonOwnership.Ours)
            throw new DaemonCliException($"pid {pid} does not answer and this CLI cannot confirm it is dg daemon; nothing was killed");
        return await ForceStopAsync(host, handle, DaemonDoesNotAnswer, ct).ConfigureAwait(false);
    }

    private static async Task<StopOutcome> RegularStopAsync(LifecycleHost host, DaemonHandle handle, CancellationToken ct)
    {
        var pid = Pid(handle);
        SignalDaemon(host, pid, ProcessSignal.Term);
        if (!await WaitUntilGoneAsync(host, [pid], host.Timeouts.RegularStopWait, ct).ConfigureAwait(false))
            throw new DaemonCliException(
                $"dg daemon (pid {pid}) did not stop within {Math.Round(host.Timeouts.RegularStopWait.TotalMilliseconds / 1000, MidpointRounding.AwayFromZero)} s \u2014 run dg daemon stop --force"
            );
        RemoveOwnPidFile(host, handle);
        host.Say($"dg daemon stopped (pid {pid})");
        return new StopOutcome.Stopped(handle.Pid, false);
    }

    private static async Task<StopOutcome> ForceStopAsync(LifecycleHost host, DaemonHandle handle, string? knownListFailure, CancellationToken ct)
    {
        var pid = Pid(handle);
        IReadOnlyList<int> servicePids = [];
        var listFailure = knownListFailure;
        if (listFailure is null)
        {
            try
            {
                servicePids = await ListServicePidsAsync(host, handle, ct).ConfigureAwait(false);
            }
            catch (Exception failure) when (failure is not OutOfMemoryException)
            {
                listFailure = Describe(failure);
            }
        }
        var stopCommands = LoginUnit.Manages(host) is { } kind ? AutostartCommands.ManagedStop(kind, host.Uid, LoginUnit.Name) : [];
        RunMark.Forget(host.Paths.DaemonDir, pid);
        if (host.Platform == "win32")
        {
            await RunAllAsync(host, stopCommands, 0, ct).ConfigureAwait(false);
            host.Control.Taskkill(pid, false);
        }
        else
        {
            SignalDaemon(host, pid, ProcessSignal.Kill);
            await RunAllAsync(host, stopCommands, 0, ct).ConfigureAwait(false);
        }
        foreach (var servicePid in servicePids)
            KillProcessTree(host, servicePid);
        if (!await WaitUntilGoneAsync(host, [pid, .. servicePids], host.Timeouts.ForceStopWait, ct).ConfigureAwait(false))
            throw new DaemonCliException(
                $"dg daemon (pid {pid}) or a job did not exit after the kill{(listFailure is null ? "" : $"; could not list the jobs ({listFailure}); a job process can still run")}"
            );
        RemoveOwnPidFile(host, handle);
        if (listFailure is not null)
            throw new DaemonCliException($"could not list the jobs ({listFailure}); a job process can still run");
        host.Say($"dg daemon stopped (pid {pid}, forced)");
        return new StopOutcome.Stopped(handle.Pid, true);
    }

    private static async Task<IReadOnlyList<int>> ListServicePidsAsync(LifecycleHost host, DaemonHandle handle, CancellationToken ct)
    {
        var port = (int)handle.Port;
        IReadOnlyList<KeyValuePair<string, string>> headers = OwnerToken.Read(host.Paths) is { } owner ? [new(CliWire.OwnerTokenHeader, owner)] : [];
        var answer = await LoopbackHttp
            .Shared.SendAsync(port, "GET", JobsPath, DaemonStartup.LoopbackHostHeader(port), headers, host.Timeouts.ListTimeout, ct)
            .ConfigureAwait(false);
        if (answer.Status is < 200 or > 299)
            throw new InvalidOperationException($"{answer.Status} {JsWhiteSpace.Trim(System.Text.Encoding.UTF8.GetString(answer.Body.Span))}");
        if (
            !JsJson.TryParse(answer.Body.Span, out var body)
            || body!.Kind != JsKind.Object
            || !body.TryGetProperty("instanceId", out var instance)
            || instance is not { Kind: JsKind.String }
            || instance.AsString() != handle.InstanceId
            || !body.TryGetProperty("jobs", out var jobs)
            || jobs is not { Kind: JsKind.Array }
        )
            throw new InvalidOperationException("the answer is not from this daemon instance");
        var pids = new List<int>();
        foreach (var entry in jobs.Items)
        {
            if (
                entry.Kind == JsKind.Object
                && entry.TryGetProperty("pid", out var pid)
                && pid is { Kind: JsKind.Number }
                && ProcessSignals.IsSignalablePid(pid.AsNumber())
                && pid.AsNumber() <= int.MaxValue
            )
                pids.Add((int)pid.AsNumber());
        }
        return pids;
    }

    private static void SignalDaemon(LifecycleHost host, int pid, ProcessSignal signal)
    {
        var result = host.Control.Send(pid, signal);
        if (result is SignalResult.Delivered or SignalResult.NoSuchProcess)
            return;
        var name = signal == ProcessSignal.Term ? "SIGTERM" : "SIGKILL";
        var code = result == SignalResult.NotPermitted ? "kill EPERM" : "kill failed";
        throw new DaemonCliException($"could not send {name} to dg daemon (pid {pid}): {code}");
    }

    private static void KillProcessTree(LifecycleHost host, int pid)
    {
        if (host.Platform == "win32")
        {
            host.Control.Taskkill(pid, true);
            return;
        }
        if (host.Control.Send(-pid, ProcessSignal.Kill) != SignalResult.Delivered && ProcessSignals.IsAlive(pid, host.Control))
            host.Control.Send(pid, ProcessSignal.Kill);
    }

    /// <summary>Clears the run mark when the commands stopped the daemon <paramref name="pid"/>; 0 names no daemon.</summary>
    internal static async Task RunAllAsync(LifecycleHost host, IReadOnlyList<string[]> commands, int pid, CancellationToken ct)
    {
        foreach (var argv in commands)
            await host.Runner.RunAsync(argv, ct).ConfigureAwait(false);
        if (pid > 0 && await WaitUntilGoneAsync(host, [pid], host.Timeouts.ForceStopWait, ct).ConfigureAwait(false))
            RunMark.Forget(host.Paths.DaemonDir, pid);
    }

    private static async Task<bool> WaitUntilGoneAsync(LifecycleHost host, int[] pids, TimeSpan wait, CancellationToken ct)
    {
        var deadline = host.Time.GetUtcNow() + wait;
        while (true)
        {
            if (!Array.Exists(pids, pid => ProcessSignals.IsAlive(pid, host.Control)))
                return true;
            if (host.Time.GetUtcNow() >= deadline)
                return false;
            await Task.Delay(host.Timeouts.Poll, host.Time, ct).ConfigureAwait(false);
        }
    }

    private static void RemoveOwnPidFile(LifecycleHost host, DaemonHandle handle)
    {
        if (PidFile.Read(host.Paths.PidPath)?.InstanceId == handle.InstanceId)
            File.Delete(host.Paths.PidPath);
    }

    private static int Pid(DaemonHandle handle) => (int)handle.Pid;

    private static string Describe(Exception failure) =>
        failure is OperationCanceledException ? "The operation timed out." : failure.Message;
}

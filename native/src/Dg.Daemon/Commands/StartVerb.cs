using System.Buffers;
using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Core.Process;
using Dg.Daemon.Autostart;
using Dg.Daemon.Errors;
using Dg.Daemon.Http;
using Dg.Daemon.Serve;

namespace Dg.Daemon.Commands;

public sealed record StartOutcome(DaemonHandle Handle, bool Started);

/// <summary>Port of commands/start.ts and ensureDaemonRunning.</summary>
public static class StartVerb
{
    public const string TimeoutText = "dg daemon did not become healthy within the startup timeout";

    public static async ValueTask<int> RunAsync(LifecycleHost host, bool json, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        var outcome = await StartAsync(host, ct).ConfigureAwait(false);
        host.Say(json ? JsonLine(outcome) : StartedLine(outcome));
        return 0;
    }

    public static string StartedLine(StartOutcome outcome)
    {
        ArgumentNullException.ThrowIfNull(outcome);
        var handle = outcome.Handle;
        var state = outcome.Started ? "started on" : "already running on";
        return $"dg daemon {state} 127.0.0.1:{JsNumberText.Of(handle.Port)} (pid {JsNumberText.Of(handle.Pid)}, version {handle.Versions.Package})";
    }

    public static async Task<StartOutcome> StartAsync(LifecycleHost host, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        var existing = PidFile.Read(host.Paths.PidPath);
        if (existing is not null && await DaemonLiveness.IsLiveAsync(existing, LoopbackHttp.Shared, ct).ConfigureAwait(false))
            return new StartOutcome(existing, false);
        DaemonStartFailure.Clear(host.Paths);
        var previousInstanceId = existing?.InstanceId;
        if (LoginUnit.Manages(host) is not { } kind)
            return await StartDetachedAsync(host, previousInstanceId, ct).ConfigureAwait(false);
        WslGuard.Check(host.Env);
        var deadline = host.Time.GetUtcNow() + host.Timeouts.StartupTimeout;
        string? failure = null;
        foreach (var argv in AutostartCommands.ManagedRestart(kind, host.Uid, LoginUnit.Name, LoginUnit.Location(host)?.Path))
        {
            var result = await host.Runner.RunAsync(argv, ct).ConfigureAwait(false);
            if (result.Code != 0)
                failure = $"{string.Join(' ', argv)} failed: {LoginUnit.FirstLine(result.Stderr)}";
        }
        var remaining = deadline - host.Time.GetUtcNow();
        var handle = await WaitAsync(host, previousInstanceId, remaining < TimeSpan.Zero ? TimeSpan.Zero : remaining, ct).ConfigureAwait(false);
        return handle is not null
            ? new StartOutcome(handle, true)
            : throw Timeout(host.Paths, failure);
    }

    private static async Task<StartOutcome> StartDetachedAsync(LifecycleHost host, string? previousInstanceId, CancellationToken ct)
    {
        WslGuard.Check(host.Env);
        host.StartDetached(new ProcessStart(host.SelfPath, ["daemon", "serve"]) { Environment = host.Env });
        var handle = await WaitAsync(host, previousInstanceId, host.Timeouts.StartupTimeout, ct).ConfigureAwait(false);
        return new StartOutcome(handle ?? throw Timeout(host.Paths, null), true);
    }

    private static async Task<DaemonHandle?> WaitAsync(LifecycleHost host, string? previousInstanceId, TimeSpan timeout, CancellationToken ct)
    {
        var deadline = host.Time.GetUtcNow() + timeout;
        while (true)
        {
            ThrowIfRecorded(host.Paths);
            var remaining = deadline - host.Time.GetUtcNow();
            if (remaining <= TimeSpan.Zero)
                return null;
            var slice = remaining < host.Timeouts.Poll ? remaining : host.Timeouts.Poll;
            var handle = await DaemonStartup.WaitForFreshAsync(host.Paths, previousInstanceId, slice, host.Time, LoopbackHttp.Shared, ct)
                .ConfigureAwait(false);
            if (handle is not null)
                return handle;
        }
    }

    private static void ThrowIfRecorded(DgPaths paths)
    {
        if (DaemonStartFailure.Read(paths) is { } recorded)
            throw Timeout(paths, null, recorded);
    }

    private static DaemonCliException Timeout(DgPaths paths, string? managedFailure, DaemonStartFailure.Record? recorded = null)
    {
        recorded ??= DaemonStartFailure.Read(paths);
        var text = TimeoutText;
        if (recorded is { } reason)
            text = $"{text} ({reason.Message})";
        if (managedFailure is not null)
            text = $"{text} ({managedFailure})";
        var code = recorded is { ExitCode: DaemonExitCodes.KeychainUnreachable }
            ? DaemonExitCodes.KeychainUnreachable
            : DaemonExitCodes.GeneralFailure;
        return new DaemonCliException(text, code);
    }

    private static string JsonLine(StartOutcome outcome)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("started");
        writer.Bool(outcome.Started);
        writer.PropertyName("pid");
        writer.Number(outcome.Handle.Pid);
        writer.PropertyName("port");
        writer.Number(outcome.Handle.Port);
        writer.PropertyName("version");
        writer.String(outcome.Handle.Versions.Package);
        writer.EndObject();
        return Encoding.UTF8.GetString(buffer.WrittenSpan);
    }
}

using Dg.Core.Daemon;
using Dg.Core.Output;
using Dg.Core.Paths;
using Dg.Core.Process;
using Dg.Daemon.Autostart;

namespace Dg.Daemon.Commands;

/// <summary>The seams of the lifecycle verbs.</summary>
public sealed class LifecycleHost
{
    public required DgPaths Paths { get; init; }

    public required IReadOnlyDictionary<string, string?> Env { get; init; }

    public required OutputWriter Output { get; init; }

    public required OutputWriter Error { get; init; }

    /// <summary>The Node platform name, such as linux, darwin or win32.</summary>
    public required string Platform { get; init; }

    public required string HomeDir { get; init; }

    public required int Uid { get; init; }

    public required IProcessControl Control { get; init; }

    public required IAutostartRunner Runner { get; init; }

    public required Func<int, string, DaemonOwnership> Identify { get; init; }

    public required TimeProvider Time { get; init; }

    public required Func<ProcessStart, int> StartDetached { get; init; }

    public required LifecycleTimeouts Timeouts { get; init; }

    public required string SelfPath { get; init; }

    public string? EnvValue(string key) => Env.TryGetValue(key, out var value) && !string.IsNullOrEmpty(value) ? value : null;

    public void Say(string line)
    {
        Output.WriteLine(line);
        Output.Flush();
    }
}

public sealed record LifecycleTimeouts
{
    public static LifecycleTimeouts Default { get; } = new();

    public TimeSpan StartupTimeout { get; init; } = DaemonStartup.StartupTimeout;

    public TimeSpan Poll { get; init; } = DaemonStartup.PollInterval;

    public TimeSpan RegularStopWait { get; init; } = TimeSpan.FromMilliseconds(255_000);

    public TimeSpan ForceStopWait { get; init; } = TimeSpan.FromMilliseconds(5_000);

    public TimeSpan ListTimeout { get; init; } = TimeSpan.FromMilliseconds(3_000);

    public TimeSpan SettingsTimeout { get; init; } = TimeSpan.FromMilliseconds(5_000);
}

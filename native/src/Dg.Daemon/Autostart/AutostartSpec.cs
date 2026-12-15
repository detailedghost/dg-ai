namespace Dg.Daemon.Autostart;

public enum AutostartKind
{
    Systemd,
    Launchd,
    Task,
}

/// <summary>What a login unit runs.</summary>
public sealed record AutostartSpec
{
    public required string Name { get; init; }

    public required IReadOnlyList<string> Argv { get; init; }

    public string? DgHome { get; init; }

    public required string LogPath { get; init; }

    public IReadOnlyList<int>? RestartPreventExitStatus { get; init; }
}

public sealed record RunResult(int Code, string Stdout, string Stderr);

/// <summary>Runs one service manager command.</summary>
public interface IAutostartRunner
{
    ValueTask<RunResult> RunAsync(IReadOnlyList<string> argv, CancellationToken ct);
}

public static class AutostartKinds
{
    public static string Name(AutostartKind kind) =>
        kind switch
        {
            AutostartKind.Systemd => "systemd",
            AutostartKind.Launchd => "launchd",
            _ => "task",
        };
}

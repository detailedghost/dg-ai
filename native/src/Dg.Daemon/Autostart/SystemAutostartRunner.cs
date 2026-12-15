using System.Text;
using Dg.Core.Process;

namespace Dg.Daemon.Autostart;

/// <summary>Port of runArgv of process.ts.</summary>
public sealed class SystemAutostartRunner(IReadOnlyDictionary<string, string?> env) : IAutostartRunner
{
    public ValueTask<RunResult> RunAsync(IReadOnlyList<string> argv, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(argv);
        try
        {
            var result = ProcessLauncher.Capture(new ProcessStart(argv[0], [.. argv.Skip(1)]) { Environment = env }, Timeout.InfiniteTimeSpan);
            return ValueTask.FromResult(new RunResult(result.Status, Encoding.UTF8.GetString(result.Stdout.Span), Encoding.UTF8.GetString(result.Stderr.Span)));
        }
        catch (ProcessLaunchException failure)
        {
            return ValueTask.FromResult(new RunResult(1, "", failure.Message));
        }
    }
}

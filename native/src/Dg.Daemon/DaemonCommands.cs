using Dg.Core.Abstractions;
using Dg.Core.Output;
using Dg.Daemon.Commands;
using Dg.Core.Cli;
using Dg.Daemon.Commands.Cli;

namespace Dg.Daemon;

public static class DaemonCommands
{
    public static ICommand[] Create(
        IReadOnlyDictionary<string, string?> env,
        OutputWriter output,
        OutputWriter error,
        ICoreRunner runner,
        string? buildVersion = null
    )
    {
        ArgumentNullException.ThrowIfNull(env);
        ArgumentNullException.ThrowIfNull(output);
        ArgumentNullException.ThrowIfNull(error);
        ArgumentNullException.ThrowIfNull(runner);
        var program = new Lazy<DaemonProgram>(() =>
            new DaemonProgram(
                DaemonCommandTree.Load,
                Handlers(env, output, error, runner),
                env,
                null,
                output,
                error,
                buildVersion
            )
        );
        return [new DaemonWordCommand("daemon", null, program), new DaemonWordCommand("job", "job", program), new DaemonWordCommand("autostart", "autostart", program)];
    }

    private static Dictionary<string, IVerbHandler> Handlers(
        IReadOnlyDictionary<string, string?> env,
        OutputWriter output,
        OutputWriter error,
        ICoreRunner runner
    )
    {
        var host = new Lazy<LifecycleHost>(() => LifecycleVerbs.System(env, output, error));
        var handlers = LifecycleVerbs.Create(() => host.Value, output);
        handlers["serve"] = new ServeVerb(env, error, runner);
        var jobs = new Lazy<JobHost>(() => JobHost.System(host.Value));
        JobVerbs.Register(handlers, () => jobs.Value);
        return handlers;
    }
}

internal sealed class DaemonWordCommand(string name, string? prefix, Lazy<DaemonProgram> program) : ICommand
{
    public string Name => name;

    public async ValueTask<int> RunAsync(ReadOnlyMemory<string> args, CancellationToken ct)
    {
        string[] argv = prefix is null ? args.ToArray() : [prefix, .. args.Span];
        return await program.Value.RunAsync(argv, ct).ConfigureAwait(false);
    }
}

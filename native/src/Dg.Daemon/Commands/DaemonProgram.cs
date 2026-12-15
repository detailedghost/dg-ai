using Dg.Core.Abstractions;
using Dg.Core.Output;
using Dg.Daemon.Commands.Cli;
using Dg.Daemon.Errors;
using Dg.Daemon.Gate;

namespace Dg.Daemon.Commands;

/// <summary>The native `dg daemon` program: the main.ts pre-commander words, then the commander-compatible parse, help and verb gate.</summary>
public sealed class DaemonProgram(
    Func<CommandNode> tree,
    IReadOnlyDictionary<string, IVerbHandler> handlers,
    IReadOnlyDictionary<string, string?> env,
    TerminalWidths? widths,
    OutputWriter output,
    OutputWriter error,
    string? buildVersion = null
)
{
    private const string NativeFlag = "DG_DAEMON_NATIVE";
    private const string VersionVariable = "DG_BUILD_VERSION";

    private TerminalWidths Widths => widths ??= TerminalWidths.Read();

    public async ValueTask<int> RunAsync(IReadOnlyList<string> argv, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(argv);
        if (!env.TryGetValue(NativeFlag, out var flag) || flag != "1")
            return ExitCodes.NotNative;
        switch (argv)
        {
            case ["--version"]:
                output.WriteLine(Version());
                output.Flush();
                return 0;
            case ["__complete", ..]:
            case ["__prestart"]:
                return ExitCodes.NotNative;
            case ["serve"]:
                return await RunVerbAsync(new CliResult.Matched(["serve"], [], new Dictionary<string, OptionValue>(), [.. argv], -1), ct)
                    .ConfigureAwait(false);
        }
        var root = tree();
        return CliParser.Parse(root, argv) switch
        {
            CliResult.HelpRequested help => PrintHelp(root, help),
            CliResult.UsageError usage => PrintUsage(root, usage),
            CliResult.Matched matched => await RunVerbAsync(matched, ct).ConfigureAwait(false),
            _ => throw new InvalidOperationException("unknown parse result"),
        };
    }

    private string Version() =>
        buildVersion ?? (env.TryGetValue(VersionVariable, out var value) && !string.IsNullOrEmpty(value) ? value : "dev");

    private int PrintHelp(CommandNode root, CliResult.HelpRequested help)
    {
        var node = Node(root, help.Path);
        var writer = help.ToStderr ? error : output;
        writer.Write(HelpFormatter.Format(node, help.ToStderr ? Widths.Stderr : Widths.Stdout));
        writer.Flush();
        return help.ToStderr ? 1 : 0;
    }

    private int PrintUsage(CommandNode root, CliResult.UsageError usage)
    {
        error.Write(usage.Message + "\n\n" + HelpFormatter.Format(Node(root, usage.Path), Widths.Stderr));
        error.Flush();
        return 1;
    }

    private async ValueTask<int> RunVerbAsync(CliResult.Matched matched, CancellationToken ct)
    {
        var path = string.Join(' ', matched.Path);
        if (!handlers.TryGetValue(path, out var handler) || !VerbGate.IsNative(path, env))
            return ExitCodes.NotNative;
        return await DaemonCli.RunAsync(() => handler.RunAsync(matched, ct), error).ConfigureAwait(false);
    }

    private static CommandNode Node(CommandNode root, IReadOnlyList<string> path) =>
        root.Find(path) ?? throw new InvalidOperationException($"no command node for '{string.Join(' ', path)}'");
}

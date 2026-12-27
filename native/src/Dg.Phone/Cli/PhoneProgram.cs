using Dg.Core.Abstractions;
using Dg.Core.Cli;
using Dg.Core.Output;

namespace Dg.Phone.Cli;

public sealed class PhoneProgram(
    Func<CommandNode> tree,
    PhoneVerbTable verbs,
    IReadOnlyDictionary<string, string?> env,
    TerminalWidths? widths,
    OutputWriter output,
    OutputWriter error,
    string version
)
{
    private const string LineOption = "line";
    private const string DgHomeOption = "dgHome";

    private TerminalWidths Widths => widths ??= TerminalWidths.Read();

    public async ValueTask<int> RunAsync(IReadOnlyList<string> argv, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(argv);
        var root = tree();
        var parsed = CliParser.Parse(root, argv);
        var homeEnv = HomeEnv(parsed);
        if (!PhoneEligibility.GateOpen(homeEnv))
            return ExitCodes.NotNative;
        return parsed is CliResult.Matched matched
            ? await RunVerbAsync(matched, homeEnv, ct).ConfigureAwait(false)
            : Explain(root, parsed);
    }

    private int Explain(CommandNode root, CliResult parsed)
    {
        switch (parsed)
        {
            case CliResult.HelpRequested { Path.Count: 0 } or CliResult.UsageError { Path.Count: 0 }:
                return ExitCodes.NotNative;
            case CliResult.HelpRequested help:
                var writer = help.ToStderr ? error : output;
                writer.Write(HelpFormatter.Format(Node(root, help.Path), help.ToStderr ? Widths.Stderr : Widths.Stdout));
                writer.Flush();
                return help.ToStderr ? 1 : 0;
            case CliResult.UsageError usage:
                error.Write(usage.Message + "\n\n" + HelpFormatter.Format(Node(root, usage.Path), Widths.Stderr));
                error.Flush();
                return 1;
            default:
                throw new InvalidOperationException("unknown parse result");
        }
    }

    private async ValueTask<int> RunVerbAsync(CliResult.Matched matched, IReadOnlyDictionary<string, string?> homeEnv, CancellationToken ct)
    {
        if (matched.Options.TryGetValue(LineOption, out var line) && line.Source == OptionValue.Cli)
            return ExitCodes.NotNative;
        if (!verbs.TryGet(string.Join(' ', matched.Path.Skip(1)), out var verb))
            return ExitCodes.NotNative;
        if (PhoneEligibility.Check(homeEnv) is not { } home)
            return ExitCodes.NotNative;
        return await verb.RunAsync(new PhoneRun(matched, home, output, error, version), ct).ConfigureAwait(false);
    }

    private IReadOnlyDictionary<string, string?> HomeEnv(CliResult parsed)
    {
        if (!parsed.Options.TryGetValue(DgHomeOption, out var home) || home.Value is not string { Length: > 0 } dir)
            return env;
        return new Dictionary<string, string?>(env, StringComparer.Ordinal) { ["DG_HOME"] = dir };
    }

    private static CommandNode Node(CommandNode root, IReadOnlyList<string> path) =>
        root.Find(path) ?? throw new InvalidOperationException($"no command node for '{string.Join(' ', path)}'");
}

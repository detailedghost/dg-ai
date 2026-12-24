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
        if (!SelectsAnotherHome(argv) && !PhoneEligibility.GateOpen(env))
            return ExitCodes.NotNative;
        var exit = Parse(argv, out var matched);
        return matched is null ? exit : await RunVerbAsync(matched, ct).ConfigureAwait(false);
    }

    private static bool SelectsAnotherHome(IReadOnlyList<string> argv)
    {
        foreach (var arg in argv)
        {
            if (arg == "--dg-home" || arg.StartsWith("--dg-home=", StringComparison.Ordinal))
                return true;
        }
        return false;
    }

    private int Parse(IReadOnlyList<string> argv, out CliResult.Matched? matched)
    {
        var root = tree();
        matched = null;
        switch (CliParser.Parse(root, argv))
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
            case CliResult.Matched parsed:
                matched = parsed;
                return 0;
            default:
                throw new InvalidOperationException("unknown parse result");
        }
    }

    private async ValueTask<int> RunVerbAsync(CliResult.Matched matched, CancellationToken ct)
    {
        if (matched.Options.TryGetValue(LineOption, out var line) && line.Source == OptionValue.Cli)
            return ExitCodes.NotNative;
        if (!verbs.TryGet(string.Join(' ', matched.Path.Skip(1)), out var verb))
            return ExitCodes.NotNative;
        var homeEnv = HomeEnv(matched);
        if (!PhoneEligibility.GateOpen(homeEnv) || PhoneEligibility.Check(homeEnv) is not { } home)
            return ExitCodes.NotNative;
        return await verb.RunAsync(new PhoneRun(matched, home, output, error, version), ct).ConfigureAwait(false);
    }

    private IReadOnlyDictionary<string, string?> HomeEnv(CliResult.Matched matched)
    {
        if (!matched.Options.TryGetValue(DgHomeOption, out var home) || home.Value is not string { Length: > 0 } dir)
            return env;
        return new Dictionary<string, string?>(env, StringComparer.Ordinal) { ["DG_HOME"] = dir };
    }

    private static CommandNode Node(CommandNode root, IReadOnlyList<string> path) =>
        root.Find(path) ?? throw new InvalidOperationException($"no command node for '{string.Join(' ', path)}'");
}

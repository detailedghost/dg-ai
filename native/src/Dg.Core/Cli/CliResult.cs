namespace Dg.Core.Cli;

/// <summary>An option value with its commander source, <c>cli</c> or <c>default</c>.</summary>
public sealed record OptionValue(object Value, string Source)
{
    public const string Cli = "cli";
    public const string DefaultSource = "default";

    public override string ToString() => $"OptionValue {{ Source = {Source} }}";
}

public abstract record CliResult
{
    private CliResult(IReadOnlyDictionary<string, OptionValue> options) => Options = options;

    public IReadOnlyDictionary<string, OptionValue> Options { get; }

    public sealed record Matched(
        IReadOnlyList<string> Path,
        IReadOnlyList<string> Arguments,
        IReadOnlyDictionary<string, OptionValue> Options,
        IReadOnlyList<string> RawArgs,
        int DashDashIndex
    ) : CliResult(Options)
    {
        public override string ToString() => $"Matched {{ Path = {string.Join(' ', Path)} }}";
    }

    public sealed record HelpRequested(IReadOnlyList<string> Path, IReadOnlyDictionary<string, OptionValue> Options, bool ToStderr)
        : CliResult(Options)
    {
        public override string ToString() => $"HelpRequested {{ Path = {string.Join(' ', Path)}, ToStderr = {ToStderr} }}";
    }

    public sealed record UsageError(IReadOnlyList<string> Path, IReadOnlyDictionary<string, OptionValue> Options, string Message)
        : CliResult(Options)
    {
        public override string ToString() => $"UsageError {{ Path = {string.Join(' ', Path)} }}";
    }
}

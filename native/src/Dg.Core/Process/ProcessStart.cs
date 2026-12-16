using System.Text;

namespace Dg.Core.Process;

public enum StdinMode
{
    Null,
    Empty,
    Text,
    Inherit,
}

public enum OutputMode
{
    Pipe,
    Inherit,
    File,
}

public sealed record ProcessStart(string Program, IReadOnlyList<string> Arguments)
{
    public string? Cwd { get; init; }
    public IReadOnlyDictionary<string, string?>? Environment { get; init; }
    public StdinMode Stdin { get; init; } = StdinMode.Null;
    public string? StdinText { get; init; }
    public OutputMode Stdout { get; init; } = OutputMode.Pipe;
    public OutputMode Stderr { get; init; } = OutputMode.Pipe;
    public string? StdoutFile { get; init; }
    public string? StderrFile { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Program = ").Append(Program).Append(", Arguments = ").Append(Arguments.Count);
        return true;
    }
}

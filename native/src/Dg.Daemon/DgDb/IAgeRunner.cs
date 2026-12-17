using System.Text;

namespace Dg.Daemon.DgDb;

public interface IAgeRunner
{
    /// <summary>Throws <see cref="AgeException"/> when age cannot start or runs past its limit.</summary>
    AgeResult Run(IReadOnlyList<string> arguments, string? stdin);
}

/// <param name="Code">The exit code of age.</param>
/// <param name="Stdout">The captured output; the caller owns it and clears it.</param>
/// <param name="Stderr">The captured error text.</param>
public sealed record AgeResult(int Code, byte[] Stdout, string Stderr)
{
    /// <summary>True when stdout passed its cap and age was stopped for it.</summary>
    public bool Overflowed { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Code = ").Append(Code).Append(", Stdout = ").Append(Stdout.Length).Append(" bytes");
        return true;
    }
}

using System.Text;
using System.Text.RegularExpressions;

namespace Dg.Core.Redact;

public sealed record RedactPattern(Regex Pattern, string Replacement);

public sealed record RedactOptions
{
    public IReadOnlyList<string> Literals { get; init; } = [];

    public IReadOnlyList<RedactPattern> ExtraPatterns { get; init; } = [];

    public SecretRegistry? Registry { get; init; }

    public IReadOnlyDictionary<string, string?>? Environment { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Literals = ").Append(Literals.Count).Append(", ExtraPatterns = ").Append(ExtraPatterns.Count);
        return true;
    }
}

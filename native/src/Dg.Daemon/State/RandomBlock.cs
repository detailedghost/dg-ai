using System.Text;

namespace Dg.Daemon.State;

public sealed record RandomBlock(
    ReadOnlyMemory<byte> IdBytes,
    ReadOnlyMemory<byte> TokenBytes,
    ReadOnlyMemory<byte> CodeBytes,
    IReadOnlyList<double> NameDraws
)
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("draws = ").Append(NameDraws.Count);
        return true;
    }
}

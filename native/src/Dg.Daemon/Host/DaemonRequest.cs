using System.Text;
using Dg.Core.Credentials;

namespace Dg.Daemon.Host;

public sealed record DaemonRequest(
    string Method,
    string Path,
    IReadOnlyDictionary<string, string> Headers,
    ReadOnlyMemory<byte> Body
)
{
    public string Query { get; init; } = "";

    public IRequestBody? BodySource { get; init; }

    public Secret? SessionToken { get; init; }

    public string? Header(string name) => Headers.TryGetValue(name, out var value) ? value : null;

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Method = ").Append(Method).Append(", Path = ").Append(Path);
        return true;
    }
}

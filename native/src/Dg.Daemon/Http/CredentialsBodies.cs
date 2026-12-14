using System.Text;
using System.Text.Json.Serialization;

namespace Dg.Daemon.Http;

public sealed record ServiceApiOk<T>
{
    public bool Ok { get; init; } = true;

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public required T Value { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Ok = ").Append(Ok);
        return true;
    }
}

public sealed record ServiceApiError
{
    public bool Ok { get; init; }

    public required string Error { get; init; }
}

public sealed record SecretNameBody(string Name);

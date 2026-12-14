using System.Text.Json.Serialization;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Http;

public sealed record JobCredentialsStatusBody(string Prefix, string Grant, CredentialSummaryBody[] Credentials);

public sealed record JobCredentialsOkBody
{
    public bool Ok { get; init; } = true;
}

public sealed record JobCredentialsDeletedBody(bool Deleted);

public sealed record JobGrantPathBody
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? Created { get; init; }

    public required string Path { get; init; }
}

public sealed record RefreshedValueBody(string Name, string UpdatedAt);

public sealed record RefreshErrorBody
{
    public bool Ok { get; init; }

    public required string Error { get; init; }

    public int? RetryAfter { get; init; }
}

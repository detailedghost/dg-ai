using System.Text;
using System.Text.Json.Serialization;
using Dg.Core.Credentials;
using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public sealed record CredentialsResultFrame<T>
{
    public string Type { get; init; } = CredentialsFormat.ResultType;

    public required string SessionId { get; init; }

    public required string RequestId { get; init; }

    public bool Ok { get; init; } = true;

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public required T Value { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("SessionId = ").Append(SessionId).Append(", RequestId = ").Append(RequestId);
        return true;
    }
}

public sealed record CredentialsErrorFrame
{
    public string Type { get; init; } = CredentialsFormat.ResultType;

    public required string SessionId { get; init; }

    public required string RequestId { get; init; }

    public bool Ok { get; init; }

    public required string Error { get; init; }
}

public sealed record CredentialsExecOutputFrame
{
    public string Type { get; init; } = CredentialsFormat.ExecOutputType;

    public required string SessionId { get; init; }

    public required string RequestId { get; init; }

    public required string Stream { get; init; }

    public required string Data { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("SessionId = ").Append(SessionId).Append(", RequestId = ").Append(RequestId).Append(", Stream = ").Append(Stream);
        return true;
    }
}

public sealed record CredentialRecordBody(Secret Value, JsValue Meta, string UpdatedAt);

public sealed record CredentialSummaryBody(string Name, JsValue Meta, string UpdatedAt);

public sealed record GrantSummaryBody(
    string Prefix,
    string CreatedAt,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? LastUsedAt
);

public sealed record GrantPathBody(string Prefix, string Path);

public sealed record IntakeBody(string Url, string ExpiresAt)
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("ExpiresAt = ").Append(ExpiresAt);
        return true;
    }
}

public sealed record ExecExitBody(int ExitCode);

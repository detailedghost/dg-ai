using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;

namespace Dg.Daemon.Store;

/// <summary>A credentials store or file effect; the ticket ties its result to the waiting request.</summary>
public interface ICredentialsEffect : IQuietEffect
{
    long Ticket { get; }
}

public interface ICredentialsResult : IDaemonMessage
{
    long Ticket { get; }
}

public sealed record CredentialRecord(Secret Value, JsValue Meta, string UpdatedAt);

public sealed record CredentialSummary(string Name, JsValue Meta, string UpdatedAt);

public sealed record GrantSummary(string Prefix, string CreatedAt, string? LastUsedAt);

public sealed record SetCredential(string Name, Secret Value, JsValue Meta, DateTimeOffset At) : ICredentialsEffect
{
    public long Ticket { get; init; }
}

public sealed record GetCredential(string Name) : ICredentialsEffect
{
    public long Ticket { get; init; }
}

public sealed record ListCredentials : ICredentialsEffect
{
    public long Ticket { get; init; }
}

public sealed record DeleteCredential(string Name) : ICredentialsEffect
{
    public long Ticket { get; init; }
}

public sealed record CreateGrant(string Prefix, DateTimeOffset At) : ICredentialsEffect
{
    public long Ticket { get; init; }
}

public sealed record VerifyGrant(string Prefix, Secret Token, DateTimeOffset At) : ICredentialsEffect
{
    public long Ticket { get; init; }
}

public sealed record InspectGrant(string Prefix, Secret? Token) : ICredentialsEffect
{
    public long Ticket { get; init; }
}

public sealed record ListGrants : ICredentialsEffect
{
    public long Ticket { get; init; }
}

public sealed record DeleteGrant(string Prefix) : ICredentialsEffect
{
    public long Ticket { get; init; }
}

public sealed record SignApproval(string Purpose, IReadOnlyList<string> Fields, DateTimeOffset At) : ICredentialsEffect
{
    public long Ticket { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Purpose = ").Append(Purpose).Append(", Fields = ").Append(Fields.Count).Append(", Ticket = ").Append(Ticket);
        return true;
    }
}

public sealed record VerifyApproval(string Purpose, IReadOnlyList<string> Fields, Secret Mac) : ICredentialsEffect
{
    public long Ticket { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Purpose = ").Append(Purpose).Append(", Fields = ").Append(Fields.Count).Append(", Ticket = ").Append(Ticket);
        return true;
    }
}

public sealed record WriteGrantToken(string Prefix, Secret Token) : ICredentialsEffect
{
    public long Ticket { get; init; }
}

public sealed record RemoveGrantToken(string Prefix) : ICredentialsEffect
{
    public long Ticket { get; init; }
}

/// <summary>Checks the exec allowlist for pw/ names and makes the private 0500 copy with its sealed environment.</summary>
public sealed record PrepareSealedExec(string Command, string Cwd, IReadOnlyList<string> Names, IReadOnlyList<KeyValuePair<string, string>> CallerEnv)
    : ICredentialsEffect
{
    public long Ticket { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Names = ").Append(Names.Count).Append(", Ticket = ").Append(Ticket);
        return true;
    }
}

public sealed record RemoveExecCopy(string Dir) : IDaemonEffect;

public sealed record NoteSecret(Secret Value) : IDaemonEffect;

public sealed record CredentialsAcked(string Name) : ICredentialsResult
{
    public long Ticket { get; init; }
}

public sealed record CredentialRead(string Name, CredentialRecord? Record) : ICredentialsResult
{
    public long Ticket { get; init; }
}

public sealed record CredentialsListed(IReadOnlyList<CredentialSummary> Entries) : ICredentialsResult
{
    public long Ticket { get; init; }
}

public sealed record CredentialDeleted(bool Existed) : ICredentialsResult
{
    public long Ticket { get; init; }
}

public sealed record GrantCreated(string Prefix, Secret Token) : ICredentialsResult
{
    public long Ticket { get; init; }
}

public sealed record GrantVerified(bool Valid) : ICredentialsResult
{
    public long Ticket { get; init; }
}

public sealed record GrantInspected(bool Row, bool Valid) : ICredentialsResult
{
    public long Ticket { get; init; }
}

public sealed record GrantsListed(IReadOnlyList<GrantSummary> Entries) : ICredentialsResult
{
    public long Ticket { get; init; }
}

public sealed record GrantDeleted(bool Existed) : ICredentialsResult
{
    public long Ticket { get; init; }
}

public sealed record ApprovalSigned(Secret Mac) : ICredentialsResult
{
    public long Ticket { get; init; }
}

public sealed record ApprovalVerified(bool Valid) : ICredentialsResult
{
    public long Ticket { get; init; }
}

public sealed record GrantTokenWritten(string Prefix, string Path) : ICredentialsResult
{
    public long Ticket { get; init; }
}

public sealed record GrantTokenRemoved(string Prefix) : ICredentialsResult
{
    public long Ticket { get; init; }
}

public sealed record SealedExecReady(string Dir, string Program, string Cwd, IReadOnlyList<KeyValuePair<string, string>> Env) : ICredentialsResult
{
    public long Ticket { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Program = ").Append(Program).Append(", Ticket = ").Append(Ticket);
        return true;
    }
}

public sealed record SealedExecRefused(string Error) : ICredentialsResult
{
    public long Ticket { get; init; }
}

/// <summary>inspectCredentialGrant with the token read from the grant file of the prefix.</summary>
public sealed record InspectGrantFile(string Prefix) : ICredentialsEffect
{
    public long Ticket { get; init; }
}

public sealed record GrantFileInspected(bool Row, bool Valid, bool TokenPresent) : ICredentialsResult
{
    public long Ticket { get; init; }
}

using System.Text.Json;
using System.Text.Json.Serialization.Metadata;
using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.Sockets;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Credentials;

internal static class CredentialsReplies
{
    public const string NotAllowed = "Credential request not allowed for this caller.";
    public const string JobsTableUnreadable = "could not read the jobs table; check the dg config";

    public const string StorageFailed = "Credential storage failed; check daemon health and encryption key access.";
    public const string ApprovalKeyRefused = "The plugin approval key never leaves the daemon; ask the daemon to sign or verify instead.";
    public const string SealedGet = "Credentials under pw/ are never returned; use dg credentials exec to run a command with them.";
    public const string ExtensionPrefix = "extension";
    public const int ErrorMaxChars = 2048;
    public const int RequestIdMaxChars = 128;

    public static string SessionIdOf(ConnectionRecord record) =>
        record.Capabilities.Count > 0 ? record.Capabilities[0].SessionId : SocketLimits.TransportErrorSessionId;

    public static byte[] Error(string sessionId, string requestId, string error) =>
        JsonSerializer.SerializeToUtf8Bytes(
            new CredentialsErrorFrame
            {
                SessionId = sessionId,
                RequestId = requestId,
                Error = error,
            },
            WireJsonContext.Default.CredentialsErrorFrame
        );

    public static byte[] Ok<T>(string sessionId, string requestId, T value, JsonTypeInfo<CredentialsResultFrame<T>> info) =>
        JsonSerializer.SerializeToUtf8Bytes(
            new CredentialsResultFrame<T>
            {
                SessionId = sessionId,
                RequestId = requestId,
                Value = value,
            },
            info
        );

    public static byte[] Output(string sessionId, string requestId, string stream, string data) =>
        JsonSerializer.SerializeToUtf8Bytes(
            new CredentialsExecOutputFrame
            {
                SessionId = sessionId,
                RequestId = requestId,
                Stream = stream,
                Data = data,
            },
            WireJsonContext.Default.CredentialsExecOutputFrame
        );

    public static CredentialRecordBody? Record(CredentialRecord? record) =>
        record is null ? null : new CredentialRecordBody(record.Value, record.Meta, record.UpdatedAt);

    public static CredentialSummaryBody[] Summaries(IReadOnlyList<CredentialSummary> entries, string? prefix)
    {
        var bodies = new List<CredentialSummaryBody>(entries.Count);
        foreach (var entry in entries)
        {
            if (prefix is null || CredentialsFormat.NameInPrefix(entry.Name, prefix))
                bodies.Add(new CredentialSummaryBody(entry.Name, entry.Meta, entry.UpdatedAt));
        }
        return [.. bodies];
    }

    public static GrantSummaryBody[] Grants(IReadOnlyList<GrantSummary> entries)
    {
        var bodies = new GrantSummaryBody[entries.Count];
        for (var i = 0; i < bodies.Length; i++)
            bodies[i] = new GrantSummaryBody(entries[i].Prefix, entries[i].CreatedAt, entries[i].LastUsedAt);
        return bodies;
    }

    public static DaemonResponse Hardened(DaemonResponse response) => response with { NoSniff = true, Headers = HttpAnswers.NoStoreHeader };

    public static DaemonResponse Text(int status, string text) => Hardened(DaemonResponse.Text(status, text));

    public static DaemonResponse Json<T>(int status, T body, JsonTypeInfo<T> info) =>
        Hardened(new DaemonResponse(status, "application/json", JsonSerializer.SerializeToUtf8Bytes(body, info)));

    public static DaemonResponse Refuse(string error, int status) => Json(status, new ServiceApiError { Error = error }, HttpJsonContext.Default.ServiceApiError);
}

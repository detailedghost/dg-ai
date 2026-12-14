using System.Text.Json;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Credentials;

internal static class PwExtReplies
{
    public const string StoreNotExtension = "pw-ext-credential-store is accepted only on the extension socket";
    public const string ReadNotExtension = "pw-ext-credential-read is accepted only on the extension socket";
    public const string StoreNotActive = "The dg session is not active; nothing was saved.";
    public const string ReadNotActive = "The dg session is not active; nothing was read.";
    private const string StoreFailedText = CredentialsReplies.StorageFailed + " Nothing was saved.";

    public static byte[] Stored(string sessionId, string requestId, string name) =>
        Serialize(new PwExtCredentialStoredFrame { SessionId = sessionId, RequestId = requestId, Ok = true, Name = name });

    public static byte[] StoreRefused(string sessionId, string requestId, string error) =>
        Serialize(new PwExtCredentialStoredFrame { SessionId = sessionId, RequestId = requestId, Ok = false, Error = error });

    public static byte[] StoreFailed(string sessionId, string requestId) => StoreRefused(sessionId, requestId, StoreFailedText);

    public static byte[] ReadFailed(string sessionId, string requestId, string error) =>
        JsonSerializer.SerializeToUtf8Bytes(
            new PwExtCredentialValueFrame { SessionId = sessionId, RequestId = requestId, Ok = false, Error = error },
            WireJsonContext.Default.PwExtCredentialValueFrame
        );

    public static byte[] Value(PwExtWait wait, CredentialRecord? record)
    {
        if (record is null)
            return ReadFailed(wait.SessionId, wait.RequestId, $"No stored credential named {wait.Name}.");
        var bound = PwExtCredentialFormat.ParseRef(wait.Name) is { IsOk: true } parsed ? parsed.Value.Site : wait.Name;
        if (wait.Site != bound && !CredentialsFormat.FillSitesOf(record.Meta).Contains(wait.Site))
        {
            return ReadFailed(
                wait.SessionId,
                wait.RequestId,
                $"{wait.Name} is for {bound} and may not be filled into {wait.Site}. A person lists extra sites with credentials set --meta fillSites=<domains>."
            );
        }
        return JsonSerializer.SerializeToUtf8Bytes(
            wait.Check
                ? new PwExtCredentialValueFrame { SessionId = wait.SessionId, RequestId = wait.RequestId, Ok = true, Checked = true }
                : new PwExtCredentialValueFrame { SessionId = wait.SessionId, RequestId = wait.RequestId, Ok = true, Value = record.Value },
            WireJsonContext.Default.PwExtCredentialValueFrame
        );
    }

    private static byte[] Serialize(PwExtCredentialStoredFrame frame) =>
        JsonSerializer.SerializeToUtf8Bytes(frame, WireJsonContext.Default.PwExtCredentialStoredFrame);
}

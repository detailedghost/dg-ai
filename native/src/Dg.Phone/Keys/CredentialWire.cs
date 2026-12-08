using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Dg.Core.Credentials;

namespace Dg.Phone.Keys;

internal static class CredentialWire
{
    internal const int MaxReplyBytes = 1 << 20;

    private const string NameRule =
        "credential name must be 1 to 128 letters, digits, dots, underscores, slashes or hyphens, starting with a letter or digit";

    public static string NormalizeName(string name)
    {
        var credential = name.ToLowerInvariant();
        return SecretRef.IsValidName(credential)
            ? credential
            : throw new GrantStoreException(NameRule);
    }

    public static async Task<JsonDocument> RequestAsync(
        ClientWebSocket socket,
        string frame,
        string requestId,
        string? sessionId,
        TimeSpan limit,
        CancellationToken cancellationToken
    )
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(limit);
        try
        {
            await socket.SendAsync(
                Encoding.UTF8.GetBytes(frame),
                WebSocketMessageType.Text,
                true,
                timeout.Token
            );
            var buffer = new byte[8192];
            using var message = new MemoryStream();
            for (; ; )
            {
                message.SetLength(0);
                ValueWebSocketReceiveResult received;
                do
                {
                    received = await socket.ReceiveAsync(buffer.AsMemory(), timeout.Token);
                    if (received.MessageType == WebSocketMessageType.Close)
                        throw new GrantStoreException("dg daemon closed the CLI connection");
                    if (message.Length + received.Count > MaxReplyBytes)
                        throw new GrantStoreException("the dg daemon CLI connection failed");
                    message.Write(buffer, 0, received.Count);
                } while (!received.EndOfMessage);
                if (received.MessageType != WebSocketMessageType.Text)
                    continue;
                JsonDocument document;
                try
                {
                    document = JsonDocument.Parse(message.ToArray());
                }
                catch (JsonException)
                {
                    continue;
                }
                if (IsReply(document.RootElement, requestId, sessionId))
                    return document;
                document.Dispose();
            }
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new GrantStoreException("dg daemon did not answer the CLI request");
        }
        catch (WebSocketException e)
        {
            throw new GrantStoreException(
                e.WebSocketErrorCode == WebSocketError.ConnectionClosedPrematurely
                    ? "dg daemon closed the CLI connection"
                    : "the dg daemon CLI connection failed"
            );
        }
    }

    public static void CheckReply(JsonElement reply)
    {
        if (reply.GetProperty("type").GetString() == "error")
            throw new GrantStoreException(
                "This dg daemon cannot serve credentials. Run dg install, then restart the daemon."
            );
        if (!reply.GetProperty("ok").GetBoolean())
            throw new GrantStoreException(
                reply.TryGetProperty("error", out var error)
                && error.ValueKind == JsonValueKind.String
                && error.GetString() is { Length: > 0 } text
                    ? text
                    : "Credential request failed."
            );
    }

    public static string? ReadValue(JsonElement reply)
    {
        CheckReply(reply);
        if (
            !reply.TryGetProperty("value", out var record)
            || record.ValueKind != JsonValueKind.Object
        )
            return null;
        return
            record.TryGetProperty("value", out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : throw new GrantStoreException(
                "the dg daemon answered with a credential that has no value"
            );
    }

    public static async Task CloseAsync(ClientWebSocket socket)
    {
        if (socket.State != WebSocketState.Open)
            return;
        using var timeout = new CancellationTokenSource(TimeSpan.FromMilliseconds(500));
        try
        {
            await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, null, timeout.Token);
        }
        catch (Exception e) when (e is WebSocketException or OperationCanceledException) { }
    }

    private static bool IsReply(JsonElement value, string requestId, string? sessionId)
    {
        if (value.ValueKind != JsonValueKind.Object || !value.TryGetProperty("type", out var type))
            return false;
        if (
            sessionId is not null
            && !(
                value.TryGetProperty("sessionId", out var session)
                && session.ValueKind == JsonValueKind.String
                && session.GetString() == sessionId
            )
        )
            return false;
        if (type.ValueKind == JsonValueKind.String && type.GetString() == "error")
            return true;
        return type.ValueKind == JsonValueKind.String
            && type.GetString() == "cli-credentials-result"
            && value.TryGetProperty("requestId", out var id)
            && id.ValueKind == JsonValueKind.String
            && id.GetString() == requestId
            && value.TryGetProperty("ok", out var ok)
            && ok.ValueKind is JsonValueKind.True or JsonValueKind.False;
    }
}

using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Dg.Core.Credentials;
using Dg.Core.Paths;
using Dg.Phone.Crypto;
using Dg.Phone.Vault;

namespace Dg.Phone.Keys;

public sealed class GrantCredentialStore(
    DgPaths paths,
    GrantStoreOptions? options = null,
    string prefix = KeyStore.GrantPrefix
) : ICredentialStore, IVaultGrant
{
    internal const int MaxReplyBytes = 1 << 20;

    private const int MaxTokenBytes = 128;
    private const string NameRule =
        "credential name must be 1 to 128 letters, digits, dots, underscores, slashes or hyphens, starting with a letter or digit";
    private const string NotRunning = "dg daemon is not running; start it with dg agent start";

    private readonly GrantStoreOptions _options = options ?? GrantStoreOptions.Default;

    public async ValueTask<string?> GetAsync(string name, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(name);
        using var reply = await ExchangeAsync("get", name, cancellationToken);
        return ReadValue(reply.RootElement);
    }

    public async ValueTask<IReadOnlyList<string>> ListNamesAsync(
        CancellationToken cancellationToken
    )
    {
        using var reply = await ExchangeAsync("list", null, cancellationToken);
        return ReadNames(reply.RootElement);
    }

    private async ValueTask<JsonDocument> ExchangeAsync(
        string operation,
        string? name,
        CancellationToken cancellationToken
    )
    {
        var token = ReadToken();
        if (token.Length == 0 || Encoding.UTF8.GetByteCount(token) > MaxTokenBytes)
            throw new GrantStoreException(
                "credentials CLI request.grant.token must be a string of at most 128 bytes"
            );
        var credential = name?.ToLowerInvariant();
        if (credential is not null && !SecretRef.IsValidName(credential))
            throw new GrantStoreException(NameRule);
        var requestId = Guid.NewGuid().ToString();
        using var socket = await ConnectAsync(token, cancellationToken);
        try
        {
            return await RequestAsync(
                socket,
                Frame(requestId, operation, credential, token),
                requestId,
                cancellationToken
            );
        }
        finally
        {
            await CloseAsync(socket);
        }
    }

    private string ReadToken()
    {
        try
        {
            return File.ReadAllText(Path.Join(paths.GrantsDir, $"{prefix}.token")).Trim();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            throw new GrantStoreException(
                $"no credential grant for {prefix}; run dg credentials grant {prefix}"
            );
        }
    }

    private async Task<ClientWebSocket> ConnectAsync(
        string token,
        CancellationToken cancellationToken
    )
    {
        if (!DaemonHandle.TryRead(paths.PidPath, out var handle))
            throw new GrantStoreException(NotRunning);
        var socket = new ClientWebSocket();
        socket.Options.Proxy = null;
        socket.Options.SetRequestHeader("X-Dg-Grant-Prefix", prefix);
        socket.Options.SetRequestHeader("X-Dg-Grant-Token", token);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(_options.Connect);
        try
        {
            await socket.ConnectAsync(new Uri($"ws://127.0.0.1:{handle.Port}/cli"), timeout.Token);
            return socket;
        }
        catch (Exception e)
            when (e is WebSocketException or OperationCanceledException or HttpRequestException)
        {
            socket.Dispose();
            cancellationToken.ThrowIfCancellationRequested();
            throw await IsLiveAsync(handle, cancellationToken)
                ? new GrantStoreException(
                    $"dg daemon refused the credential grant for {prefix}; run dg credentials grant {prefix} to rotate it"
                )
                : new GrantStoreException(NotRunning);
        }
    }

    private async Task<JsonDocument> RequestAsync(
        ClientWebSocket socket,
        string frame,
        string requestId,
        CancellationToken cancellationToken
    )
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(_options.Request);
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
                if (IsReply(document.RootElement, requestId))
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

    private static void CheckReply(JsonElement reply)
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

    private static string? ReadValue(JsonElement reply)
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

    private static List<string> ReadNames(JsonElement reply)
    {
        CheckReply(reply);
        List<string> names = [];
        if (!reply.TryGetProperty("value", out var list) || list.ValueKind != JsonValueKind.Array)
            return names;
        foreach (var entry in list.EnumerateArray())
        {
            if (
                entry.ValueKind == JsonValueKind.Object
                && entry.TryGetProperty("name", out var name)
                && name.ValueKind == JsonValueKind.String
            )
                names.Add(name.GetString()!);
        }
        return names;
    }

    private static bool IsReply(JsonElement value, string requestId)
    {
        if (value.ValueKind != JsonValueKind.Object || !value.TryGetProperty("type", out var type))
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

    private string Frame(string requestId, string operation, string? name, string token)
    {
        var builder = new StringBuilder("{\"type\":\"cli-credentials-request\",\"requestId\":");
        EventId.AppendString(builder, requestId);
        builder.Append(",\"operation\":\"").Append(operation).Append('"');
        if (name is not null)
        {
            builder.Append(",\"name\":");
            EventId.AppendString(builder, name);
        }
        builder.Append(",\"grant\":{\"prefix\":");
        EventId.AppendString(builder, prefix);
        builder.Append(",\"token\":");
        EventId.AppendString(builder, token);
        return builder.Append("}}").ToString();
    }

    private async Task<bool> IsLiveAsync(DaemonHandle handle, CancellationToken cancellationToken)
    {
        using var client = new HttpClient(new SocketsHttpHandler { UseProxy = false });
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(_options.Health);
        try
        {
            using var response = await client.GetAsync(
                $"http://127.0.0.1:{handle.Port}/healthz",
                timeout.Token
            );
            if (!response.IsSuccessStatusCode)
                return false;
            using var body = JsonDocument.Parse(
                await response.Content.ReadAsStringAsync(timeout.Token)
            );
            return body.RootElement.ValueKind == JsonValueKind.Object
                && body.RootElement.TryGetProperty("instanceId", out var instance)
                && instance.ValueKind == JsonValueKind.String
                && instance.GetString() == handle.InstanceId;
        }
        catch (Exception e)
            when (e is HttpRequestException or OperationCanceledException or JsonException)
        {
            cancellationToken.ThrowIfCancellationRequested();
            return false;
        }
    }

    private static async Task CloseAsync(ClientWebSocket socket)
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
}

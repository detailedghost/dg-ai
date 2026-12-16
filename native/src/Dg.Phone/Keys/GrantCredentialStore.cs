using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Dg.Core.Credentials;
using Dg.Core.Files;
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
    private const int MaxTokenBytes = 128;
    private const string NotRunning = "dg daemon is not running; start it with dg agent start";

    private readonly GrantStoreOptions _options = options ?? GrantStoreOptions.Default;

    public async ValueTask<string?> GetAsync(string name, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(name);
        using var reply = await ExchangeAsync("get", name, cancellationToken);
        return CredentialWire.ReadValue(reply.RootElement);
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
        var credential = name is null ? null : CredentialWire.NormalizeName(name);
        var requestId = Guid.NewGuid().ToString();
        using var socket = await ConnectAsync(token, cancellationToken);
        try
        {
            return await CredentialWire.RequestAsync(
                socket,
                Frame(requestId, operation, credential, token),
                requestId,
                null,
                _options.Request,
                cancellationToken
            );
        }
        finally
        {
            await CredentialWire.CloseAsync(socket);
        }
    }

    private string ReadToken()
    {
        try
        {
            return PrivateFile.ReadAllText(Path.Join(paths.GrantsDir, $"{prefix}.token")).Trim();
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

    private static List<string> ReadNames(JsonElement reply)
    {
        CredentialWire.CheckReply(reply);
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
}

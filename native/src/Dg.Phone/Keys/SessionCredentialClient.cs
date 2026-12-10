using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Dg.Core.Paths;
using Dg.Phone.Crypto;
using Dg.Phone.Vault;

namespace Dg.Phone.Keys;

public sealed class SessionCredentialClient(
    DgPaths paths,
    IReadOnlyDictionary<string, string?> env,
    GrantStoreOptions? options = null
) : IVaultSession
{
    private const string NotRunning = "dg daemon is not running; start it with dg agent start";
    private const string NoSession = "no dg session is registered for this process";
    internal const string VaultCreator = "dg phone vault";
    internal const string KeyCreator = "dg phone";

    private readonly GrantStoreOptions _options = options ?? GrantStoreOptions.Default;

    public async ValueTask<string?> GetAsync(string name, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(name);
        using var reply = await ExchangeAsync("get", name, null, null, null, cancellationToken);
        return CredentialWire.ReadValue(reply.RootElement);
    }

    public ValueTask SetAsync(string name, string value, CancellationToken cancellationToken) =>
        SetAsync(name, value, cancellationToken, VaultCreator);

    internal async ValueTask SetAsync(
        string name,
        string value,
        CancellationToken cancellationToken,
        string createdBy
    )
    {
        ArgumentNullException.ThrowIfNull(name);
        ArgumentNullException.ThrowIfNull(value);
        using var reply = await ExchangeAsync("set", name, value, null, createdBy, cancellationToken);
        CredentialWire.CheckReply(reply.RootElement);
    }

    public async ValueTask GrantAsync(string prefix, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(prefix);
        using var reply = await ExchangeAsync("grant", null, null, prefix, null, cancellationToken);
        CredentialWire.CheckReply(reply.RootElement);
    }

    public async ValueTask<bool> DeleteAsync(string name, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(name);
        using var reply = await ExchangeAsync("delete", name, null, null, null, cancellationToken);
        CredentialWire.CheckReply(reply.RootElement);
        return reply.RootElement.TryGetProperty("value", out var removed)
            && removed.ValueKind == JsonValueKind.True;
    }

    internal async ValueTask<bool> HasSessionAsync(CancellationToken cancellationToken) =>
        await new CliSessionResolver(paths, env, Directory.GetCurrentDirectory(), _options)
            .ResolveAsync(cancellationToken) is not null;

    private async ValueTask<JsonDocument> ExchangeAsync(
        string operation,
        string? name,
        string? value,
        string? prefix,
        string? createdBy,
        CancellationToken cancellationToken
    )
    {
        var resolver = new CliSessionResolver(
            paths,
            env,
            Directory.GetCurrentDirectory(),
            _options
        );
        var session =
            await resolver.ResolveAsync(cancellationToken)
            ?? throw new GrantStoreException(NoSession);
        var requestId = Guid.NewGuid().ToString();
        var frame = Frame(
            requestId,
            operation,
            name is null ? null : CredentialWire.NormalizeName(name),
            value,
            prefix,
            createdBy
        );
        using var socket = await ConnectAsync(session, cancellationToken);
        try
        {
            return await CredentialWire.RequestAsync(
                socket,
                frame,
                requestId,
                session.SessionId,
                _options.Request,
                cancellationToken
            );
        }
        finally
        {
            await CredentialWire.CloseAsync(socket);
        }
    }

    private async Task<ClientWebSocket> ConnectAsync(
        CliSession session,
        CancellationToken cancellationToken
    )
    {
        var socket = new ClientWebSocket();
        socket.Options.Proxy = null;
        socket.Options.SetRequestHeader("X-Dg-Session-Id", session.SessionId);
        socket.Options.SetRequestHeader("X-Dg-Session-Token", session.Token);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(_options.Connect);
        try
        {
            await socket.ConnectAsync(
                new Uri($"ws://127.0.0.1:{session.Port}/cli"),
                timeout.Token
            );
            return socket;
        }
        catch (Exception e)
            when (e is WebSocketException or OperationCanceledException or HttpRequestException)
        {
            socket.Dispose();
            cancellationToken.ThrowIfCancellationRequested();
            throw new GrantStoreException(NotRunning);
        }
    }

    internal static string Frame(
        string requestId,
        string operation,
        string? name,
        string? value,
        string? prefix,
        string? createdBy
    )
    {
        var builder = new StringBuilder("{\"type\":\"cli-credentials-request\",\"requestId\":");
        EventId.AppendString(builder, requestId);
        builder.Append(",\"operation\":\"").Append(operation).Append('"');
        if (name is not null)
        {
            builder.Append(",\"name\":");
            EventId.AppendString(builder, name);
        }
        if (value is not null)
        {
            builder.Append(",\"value\":");
            EventId.AppendString(builder, value);
            builder.Append(",\"meta\":{\"createdBy\":");
            EventId.AppendString(builder, createdBy ?? "");
            builder.Append('}');
        }
        if (prefix is not null)
        {
            builder.Append(",\"prefix\":");
            EventId.AppendString(builder, prefix);
        }
        return builder.Append('}').ToString();
    }
}

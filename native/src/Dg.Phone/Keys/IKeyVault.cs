namespace Dg.Phone.Keys;

internal interface IKeyVault
{
    ValueTask<bool> HasSessionAsync(CancellationToken cancellationToken);

    ValueTask<string?> GetAsync(string name, CancellationToken cancellationToken);

    ValueTask SetAsync(string name, string value, CancellationToken cancellationToken);

    ValueTask GrantAsync(string prefix, CancellationToken cancellationToken);

    ValueTask<bool> DeleteAsync(string name, CancellationToken cancellationToken);
}

internal sealed class SessionKeyVault(SessionCredentialClient client) : IKeyVault
{
    public ValueTask<bool> HasSessionAsync(CancellationToken cancellationToken) =>
        client.HasSessionAsync(cancellationToken);

    public ValueTask<string?> GetAsync(string name, CancellationToken cancellationToken) =>
        client.GetAsync(name, cancellationToken);

    public ValueTask SetAsync(string name, string value, CancellationToken cancellationToken) =>
        client.SetAsync(name, value, cancellationToken, SessionCredentialClient.KeyCreator);

    public ValueTask GrantAsync(string prefix, CancellationToken cancellationToken) =>
        client.GrantAsync(prefix, cancellationToken);

    public ValueTask<bool> DeleteAsync(string name, CancellationToken cancellationToken) =>
        client.DeleteAsync(name, cancellationToken);
}

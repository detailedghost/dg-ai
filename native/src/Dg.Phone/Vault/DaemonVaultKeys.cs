using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Dg.Phone.Keys;

namespace Dg.Phone.Vault;

public sealed partial class DaemonVaultKeys(
    IVaultGrant grant,
    IVaultSession? session,
    string phoneRoot,
    Func<int, byte[]>? random = null
) : IVaultKeys
{
    internal const string KeyLockFile = "vault-key.lock";

    [GeneratedRegex(@"^[0-9a-f]{64}\z")]
    private static partial Regex KeyPattern();

    public async ValueTask<byte[]?> EnsureAsync(string period, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(period);
        if (await ReadAsync(period, cancellationToken) is { } existing)
            return existing;
        if (session is null)
            return null;
        return await FileLock.WithAsync(
            phoneRoot,
            KeyLockFile,
            "another dg process is making the vault key; try again",
            () => MakeAsync(period, cancellationToken),
            cancellationToken
        );
    }

    public async ValueTask DropOldAsync(long now, CancellationToken cancellationToken)
    {
        IReadOnlyList<string> names;
        try
        {
            names = await grant.ListNamesAsync(cancellationToken);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            return;
        }
        var prefix = $"{VaultNames.GrantPrefix}/";
        List<string> doomed = [];
        foreach (var name in names)
        {
            if (!name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                continue;
            if (
                KeyPeriods.EndOf(name[prefix.Length..]) is { } end
                && end + VaultNames.KeyGraceSeconds <= now
            )
                doomed.Add(name);
        }
        if (doomed.Count == 0 || session is null)
            return;
        try
        {
            foreach (var name in doomed)
                await session.DeleteAsync(name, cancellationToken);
        }
        catch (Exception e) when (e is not OperationCanceledException) { }
    }

    private async ValueTask<byte[]?> ReadAsync(string period, CancellationToken cancellationToken)
    {
        var name = VaultNames.KeyName(period);
        var fallback = session;
        string? value;
        try
        {
            value = await grant.GetAsync(name, cancellationToken);
        }
        catch (Exception e) when (e is not OperationCanceledException && fallback is not null)
        {
            value = await fallback.GetAsync(name, cancellationToken);
        }
        if (value is null)
            return null;
        return KeyPattern().IsMatch(value)
            ? Convert.FromHexString(value)
            : throw new KeyException($"the credential {name} does not hold a vault key");
    }

    private async ValueTask<byte[]?> MakeAsync(string period, CancellationToken cancellationToken)
    {
        if (await ReadAsync(period, cancellationToken) is { } stored)
            return stored;
        var name = VaultNames.KeyName(period);
        var value = Convert.ToHexStringLower(
            random is null ? RandomNumberGenerator.GetBytes(VaultNames.KeyBytes) : random(VaultNames.KeyBytes)
        );
        try
        {
            await session!.SetAsync(name, value, cancellationToken);
            await session.GrantAsync(VaultNames.GrantPrefix, cancellationToken);
            return await ReadAsync(period, cancellationToken);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            await CleanUpOrphanAsync(name, value, cancellationToken);
            return null;
        }
    }

    private async ValueTask CleanUpOrphanAsync(string name, string own, CancellationToken cancellationToken)
    {
        try
        {
            if (await session!.GetAsync(name, cancellationToken) == own)
                await session.DeleteAsync(name, cancellationToken);
        }
        catch (Exception e) when (e is not OperationCanceledException) { }
    }
}

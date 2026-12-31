using Dg.Phone.Receive;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;
using Dg.Phone.Vault;

namespace Dg.Phone.Tests.Vault;

public sealed class PhiVaultTests : IDisposable
{
    private readonly PhoneDbHarness _harness = new();
    private readonly PhoneDb _db;
    private readonly FakeVault _vault = new();

    public PhiVaultTests() => _db = _harness.Open();

    public void Dispose()
    {
        _db.Dispose();
        _harness.Dispose();
    }

    private static StoredRow Row => new("in", "npub1s", 0, null, "ext", null);

    private static Message Msg(string text = "secret") => new("id1", PhoneDbHarness.Start, "npub1s", text) { Phi = true };

    private async Task<PhiVault> LoadedAsync()
    {
        var cache = new VaultKeyCache(new DaemonVaultKeys(_vault, _vault, _harness.Dir), _harness.Time);
        await cache.RefreshAsync();
        return new PhiVault(_harness.Dir, cache, _harness.Time);
    }

    [Fact]
    public async Task Seal_KeyLoaded_StoresThePlaceholderAndOneVaultFile()
    {
        var vault = await LoadedAsync();
        string? text = null;

        var inserted = vault.Seal(_db, Msg(), Row, "1555", t => { text = t; return true; });

        Assert.True(inserted);
        Assert.StartsWith("[PHI: vault item 1555-", text);
        Assert.EndsWith(" from +1555]", text);
        Assert.Single(Directory.GetFiles(Path.Join(_harness.Dir, "vault")));
    }

    [Fact]
    public void Seal_NoKeyLoaded_StoresVaultUnavailableAndNoFile()
    {
        var cache = new VaultKeyCache(new DaemonVaultKeys(_vault, null, _harness.Dir), _harness.Time);
        var vault = new PhiVault(_harness.Dir, cache, _harness.Time);
        string? text = null;

        vault.Seal(_db, Msg(), Row, "1555", t => { text = t; return true; });

        Assert.Equal("[PHI: vault unavailable from +1555]", text);
        Assert.False(Directory.Exists(Path.Join(_harness.Dir, "vault")));
    }

    [Fact]
    public async Task Seal_RowAlreadyStored_RemovesTheItemItJustSealed()
    {
        var vault = await LoadedAsync();

        var inserted = vault.Seal(_db, Msg(), Row, "1555", _ => false);

        Assert.False(inserted);
        Assert.Empty(Directory.GetFiles(Path.Join(_harness.Dir, "vault")));
        Assert.False(_db.VaultNameTaken("anything"));
    }

    [Fact]
    public async Task Seal_StorageFull_StoresStorageFullText()
    {
        var vault = await LoadedAsync();
        Directory.CreateDirectory(Path.Join(_harness.Dir, "files"));
        await using (var big = new FileStream(Path.Join(_harness.Dir, "files", "big"), FileMode.Create))
            big.SetLength(ReceiveStorage.FilesByteCap);
        string? text = null;

        vault.Seal(_db, Msg(), Row, "1555", t => { text = t; return true; });

        Assert.Equal("[PHI: storage full from +1555]", text);
    }

    [Fact]
    public async Task WriteLocked_HoldsTheVaultWriteLockAndLetsSealRunInside()
    {
        var vault = await LoadedAsync();
        bool? lockFree = null;
        string? text = null;

        var inserted = vault.WriteLocked(() =>
        {
            using (var other = FileLock.TryAcquire(_harness.Dir, VaultItems.WriteLockFile))
                lockFree = other is not null;
            return vault.Seal(_db, Msg(), Row, "1555", t => { text = t; return true; });
        });

        Assert.True(inserted);
        Assert.False(lockFree);
        Assert.StartsWith("[PHI: vault item 1555-", text);
    }
}

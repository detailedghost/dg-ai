using Dg.Phone.Tests.Store;
using Dg.Phone.Vault;

namespace Dg.Phone.Tests.Vault;

public sealed class VaultKeyCacheTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-vault-cache-").FullName;
    private readonly FakeVault _vault = new();
    private readonly MutableTime _time = new(PhoneDbHarness.Start);

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private VaultKeyCache Cache(bool session = true) =>
        new(new DaemonVaultKeys(_vault, session ? _vault : null, _root), _time);

    [Fact]
    public async Task Peek_BeforeARefresh_GivesNothingThenHoldsThisAndNextPeriod()
    {
        var cache = Cache();

        Assert.Null(cache.Peek());
        await cache.RefreshAsync();

        Assert.Equal("2027-w02", cache.Peek()!.Period);
        Assert.Equal(["phone-vault/2027-w02", "phone-vault/2027-w03"], _vault.Writes);
    }

    [Fact]
    public async Task CurrentAsync_AtAPeriodEdge_NeedsNoStoreCallInTheNewPeriod()
    {
        var cache = Cache();
        await cache.RefreshAsync();
        var writes = _vault.Writes.Count;
        var reads = _vault.GrantReads;
        _time.Seconds = KeyPeriods.EndOf("2027-w02")!.Value;

        var key = await cache.CurrentAsync();

        Assert.Equal("2027-w03", key!.Period);
        Assert.Equal(writes, _vault.Writes.Count);
        Assert.Equal(reads, _vault.GrantReads);
    }

    [Fact]
    public async Task RefreshAsync_PeriodTurnsOver_MakesTheFollowingKeyAndDropsOldOnes()
    {
        var cache = Cache();
        await cache.RefreshAsync();
        _time.Seconds = KeyPeriods.EndOf("2027-w02")!.Value + VaultNames.KeyGraceSeconds;

        await cache.RefreshAsync();

        Assert.Contains("phone-vault/2027-w04", _vault.Writes);
        Assert.Equal(["phone-vault/2027-w02"], _vault.Deleted);
        Assert.Equal("2027-w03", cache.Peek()!.Period);
    }

    [Fact]
    public async Task CurrentAsync_NothingLoaded_LoadsOnDemand()
    {
        var key = await Cache().CurrentAsync();

        Assert.Equal("2027-w02", key!.Period);
        Assert.Equal(32, key.Key.Length);
    }

    [Fact]
    public async Task CurrentAsync_StoreCannotMakeAKey_GivesNothing()
    {
        Assert.Null(await Cache(session: false).CurrentAsync());
    }

    [Fact]
    public async Task RefreshAsync_CalledTwiceAtOnce_RunsOnce()
    {
        var cache = Cache();

        await Task.WhenAll(cache.RefreshAsync(), cache.RefreshAsync());

        Assert.Equal(2, _vault.Writes.Count);
    }
}

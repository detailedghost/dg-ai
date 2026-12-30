using System.Net;
using Dg.Phone.Keys;
using Dg.Phone.Vault;

namespace Dg.Phone.Tests.Vault;

public sealed class DaemonVaultKeysTests : IDisposable
{
    private const string Period = "2027-w02";
    private const string Name = "phone-vault/2027-w02";

    private readonly string _root = Directory.CreateTempSubdirectory("dg-vault-keys-").FullName;
    private readonly FakeVault _vault = new();

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private DaemonVaultKeys Keys(bool session = true, byte fill = 0xab) =>
        new(_vault, session ? _vault : null, _root, count => Enumerable.Repeat(fill, count).ToArray());

    [Fact]
    public async Task EnsureAsync_KeyMissing_MakesItUnderItsNameAndGrantsOnlyTheVaultPrefix()
    {
        var key = await Keys().EnsureAsync(Period, CancellationToken.None);

        Assert.Equal(Enumerable.Repeat((byte)0xab, 32).ToArray(), key);
        Assert.Equal("ab", _vault.Store[Name][..2]);
        Assert.Equal([Name], _vault.Writes);
        Assert.Equal(["phone-vault"], _vault.Grants);
    }

    [Fact]
    public async Task EnsureAsync_UppercaseWeek_ReadsTheLowercaseKey()
    {
        await Keys().EnsureAsync(Period, CancellationToken.None);

        var key = await Keys(fill: 0xcd).EnsureAsync("2027-W02", CancellationToken.None);

        Assert.Equal(Enumerable.Repeat((byte)0xab, 32).ToArray(), key);
        Assert.Single(_vault.Writes);
    }

    [Fact]
    public async Task EnsureAsync_KeyExists_WritesNothing()
    {
        _vault.Store[Name] = new string('1', 64);

        var key = await Keys().EnsureAsync(Period, CancellationToken.None);

        Assert.Equal(Enumerable.Repeat((byte)0x11, 32).ToArray(), key);
        Assert.Empty(_vault.Writes);
    }

    [Fact]
    public async Task EnsureAsync_NoSessionAndNoKey_GivesNull()
    {
        Assert.Null(await Keys(session: false).EnsureAsync(Period, CancellationToken.None));
        Assert.Empty(_vault.Writes);
    }

    [Fact]
    public async Task EnsureAsync_GrantGoneButSessionHoldsKey_ReadsThroughTheSession()
    {
        _vault.Store[Name] = new string('2', 64);
        _vault.GrantMissing = true;

        var key = await Keys().EnsureAsync(Period, CancellationToken.None);

        Assert.Equal(Enumerable.Repeat((byte)0x22, 32).ToArray(), key);
        Assert.Empty(_vault.Writes);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task EnsureAsync_StoredValueIsNotAKey_ThrowsAndOverwritesNothing(bool session)
    {
        _vault.Store[Name] = "not-a-key";

        await Assert.ThrowsAsync<KeyException>(async () =>
            await Keys(session).EnsureAsync(Period, CancellationToken.None)
        );

        Assert.Empty(_vault.Writes);
        Assert.Equal("not-a-key", _vault.Store[Name]);
    }

    [Fact]
    public async Task EnsureAsync_GrantAndSessionReadsBothFail_ThrowsAndMakesNoKey()
    {
        _vault.Store[Name] = new string('3', 64);
        _vault.GrantMissing = true;
        _vault.SessionReadFails = true;

        await Assert.ThrowsAsync<IOException>(async () =>
            await Keys().EnsureAsync(Period, CancellationToken.None)
        );

        Assert.Empty(_vault.Writes);
        Assert.Empty(_vault.Grants);
        Assert.Equal(new string('3', 64), _vault.Store[Name]);
    }

    [Fact]
    public async Task EnsureAsync_GrantReadFailsAndThereIsNoSession_Throws()
    {
        _vault.GrantMissing = true;

        await Assert.ThrowsAsync<InvalidOperationException>(async () =>
            await Keys(session: false).EnsureAsync(Period, CancellationToken.None)
        );

        Assert.Empty(_vault.Writes);
    }

    [Fact]
    public async Task EnsureAsync_SaveFails_CleansUpTheOrphanAndGivesNull()
    {
        _vault.SetFault = _ => new IOException("daemon went away");

        Assert.Null(await Keys().EnsureAsync(Period, CancellationToken.None));
        Assert.Empty(_vault.Store);
    }

    [Fact]
    public async Task EnsureAsync_GrantFailsAfterSave_DeletesTheKeyItWrote()
    {
        var keys = new DaemonVaultKeys(_vault, new GrantFails(_vault), _root, count => new byte[count]);

        Assert.Null(await keys.EnsureAsync(Period, CancellationToken.None));
        Assert.Equal([Name], _vault.Deleted);
    }

    [Fact]
    public async Task EnsureAsync_LockHeldByLiveProcess_WaitsUntilTheHolderReleases()
    {
        var holder = $$"""{"pid":{{Environment.ProcessId}},"host":"{{Dns.GetHostName()}}","id":"x"}""";
        await File.WriteAllTextAsync(Path.Join(_root, DaemonVaultKeys.KeyLockFile), holder, TestContext.Current.CancellationToken);
        var pending = Keys().EnsureAsync(Period, CancellationToken.None);

        await Task.Delay(300, TestContext.Current.CancellationToken);

        Assert.False(pending.IsCompleted);
        await ReleaseHolderAsync(Path.Join(_root, DaemonVaultKeys.KeyLockFile));
        Assert.NotNull(await pending);
    }

    private static async Task ReleaseHolderAsync(string path)
    {
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                File.Delete(path);
                return;
            }
            catch (IOException) when (attempt < 20)
            {
                await Task.Delay(25, TestContext.Current.CancellationToken);
            }
        }
    }

    [Fact]
    public async Task EnsureAsync_TwoCallersAtOnce_MakeOneKey()
    {
        var keys = Keys();

        var results = await Task.WhenAll(
            keys.EnsureAsync(Period, CancellationToken.None).AsTask(),
            keys.EnsureAsync(Period, CancellationToken.None).AsTask()
        );

        Assert.Single(_vault.Writes);
        Assert.Equal(results[0], results[1]);
    }

    [Fact]
    public async Task DropOldAsync_PeriodEndedMoreThan48HoursAgo_DeletesOnlyThatKey()
    {
        var end = KeyPeriods.EndOf("2027-w02")!.Value;
        _vault.Store["phone-vault/2027-w02"] = new string('1', 64);
        _vault.Store["phone-vault/2027-w03"] = new string('2', 64);
        _vault.Store["phone-friend/2027-w02"] = new string('3', 64);
        _vault.Store["phone-vault/notes"] = "x";

        await Keys().DropOldAsync(end + VaultNames.KeyGraceSeconds - 1, CancellationToken.None);
        Assert.Empty(_vault.Deleted);

        await Keys().DropOldAsync(end + VaultNames.KeyGraceSeconds, CancellationToken.None);
        Assert.Equal(["phone-vault/2027-w02"], _vault.Deleted);
        Assert.Contains("phone-vault/2027-w03", _vault.Store.Keys);
        Assert.Contains("phone-friend/2027-w02", _vault.Store.Keys);
        Assert.Contains("phone-vault/notes", _vault.Store.Keys);
    }

    [Fact]
    public async Task DropOldAsync_UppercaseWeekName_IsSelectedAndDeleted()
    {
        _vault.Store["phone-vault/2027-W02"] = new string('1', 64);

        await Keys().DropOldAsync(long.MaxValue / 2, CancellationToken.None);

        Assert.Equal(["phone-vault/2027-W02"], _vault.Deleted);
    }

    [Fact]
    public async Task DropOldAsync_NoSession_LeavesOldKeys()
    {
        _vault.Store[Name] = new string('1', 64);

        await Keys(session: false).DropOldAsync(long.MaxValue / 2, CancellationToken.None);

        Assert.Empty(_vault.Deleted);
    }

    [Fact]
    public async Task DropOldAsync_ListFails_DoesNothing()
    {
        _vault.Store[Name] = new string('1', 64);
        _vault.ListFails = true;

        await Keys().DropOldAsync(long.MaxValue / 2, CancellationToken.None);

        Assert.Empty(_vault.Deleted);
    }

    private sealed class GrantFails(FakeVault inner) : IVaultSession
    {
        public ValueTask<string?> GetAsync(string name, CancellationToken cancellationToken) =>
            ((IVaultSession)inner).GetAsync(name, cancellationToken);

        public ValueTask SetAsync(string name, string value, CancellationToken cancellationToken) =>
            inner.SetAsync(name, value, cancellationToken);

        public ValueTask GrantAsync(string prefix, CancellationToken cancellationToken) =>
            throw new IOException("grant refused");

        public ValueTask<bool> DeleteAsync(string name, CancellationToken cancellationToken) =>
            inner.DeleteAsync(name, cancellationToken);
    }
}

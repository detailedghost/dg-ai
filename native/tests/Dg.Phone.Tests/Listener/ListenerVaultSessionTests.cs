using Dg.Phone.Listener;
using Dg.Phone.Nostr;
using Dg.Phone.Tests.Receive;
using Dg.Phone.Vault;

namespace Dg.Phone.Tests.Listener;

public sealed class ListenerVaultSessionTests
{
    private const string Sealed = "SELECT COUNT(*) AS n FROM vault_items";

    private static string PeriodKeyName(int offset) =>
        VaultNames.KeyName(KeyPeriods.Of(ListenerRig.Start, offset));

    private static async Task<ListenerRig> StartedAsync(bool vaultKeys, bool vaultSession, bool sessionDown = false)
    {
        var rig = new ListenerRig(vaultKeys: vaultKeys, vaultSession: vaultSession);
        rig.Vault.SessionDown = sessionDown;
        rig.Start_();
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);
        return rig;
    }

    private static string[] PhiTexts(ListenerRig rig) =>
        [
            .. TableDump
                .Rows(rig.Db, "SELECT text FROM messages WHERE sender != 'phone' ORDER BY ts, id")
                .Select(static row => (string)row["text"]!),
        ];

    [Fact]
    public async Task RunAsync_PeriodKeysMissingAndASessionResolves_MakesBothKeysAndSealsReceivedPhi()
    {
        using var rig = await StartedAsync(vaultKeys: false, vaultSession: true);

        rig.Pool.Deliver(rig.FromPeer("blood pressure 120/80", ListenerRig.Start - 5, [NostrTags.Phi, "1"]));
        await rig.WaitUntilAsync(() => rig.Count(Sealed) == 1);

        Assert.Equal([PeriodKeyName(0), PeriodKeyName(1)], rig.Vault.Writes);
        Assert.Equal(["phone-vault", "phone-vault"], rig.Vault.Grants);
        var texts = PhiTexts(rig);
        Assert.StartsWith("[PHI: vault item alice-", Assert.Single(texts));
        Assert.DoesNotContain("blood pressure", texts[0]);
    }

    [Fact]
    public async Task RunAsync_PeriodKeysMissingAndNoSession_StoresTheVaultUnavailablePlaceholder()
    {
        using var rig = await StartedAsync(vaultKeys: false, vaultSession: false);

        rig.Pool.Deliver(rig.FromPeer("blood pressure 120/80", ListenerRig.Start - 5, [NostrTags.Phi, "1"]));
        await rig.WaitUntilAsync(() => PhiTexts(rig).Length == 1);

        Assert.Equal(["[PHI: vault unavailable from +alice]"], PhiTexts(rig));
        Assert.Empty(rig.Vault.Writes);
        Assert.Equal(0, rig.Count(Sealed));
    }

    [Fact]
    public async Task RunAsync_SessionAppearsAfterStart_MakesTheKeysAtTheNextSweepAndSealsFromThenOn()
    {
        using var rig = await StartedAsync(vaultKeys: false, vaultSession: true, sessionDown: true);
        rig.Pool.Deliver(rig.FromPeer("first reading", ListenerRig.Start - 5, [NostrTags.Phi, "1"]));
        await rig.WaitUntilAsync(() => PhiTexts(rig).Length == 1);
        Assert.Equal(["[PHI: vault unavailable from +alice]"], PhiTexts(rig));

        rig.Vault.SessionDown = false;
        rig.Time.Advance(ListenerOptions.StuckRetryInterval);
        await rig.WaitUntilAsync(() => rig.Vault.Writes.Count == 2);
        rig.Pool.Deliver(rig.FromPeer("second reading", ListenerRig.Start - 4, [NostrTags.Phi, "1"]));
        await rig.WaitUntilAsync(() => rig.Count(Sealed) == 1);

        Assert.Equal(1, rig.Count(Sealed));
        Assert.Contains(PhiTexts(rig), static text => text.StartsWith("[PHI: vault item alice-", StringComparison.Ordinal));
    }

    [Fact]
    public async Task RunAsync_ExpiredPeriodKeyInTheStore_IsDeletedThroughTheSession()
    {
        var old = "phone-vault/2000-w01";
        using var rig = new ListenerRig(vaultSession: true);
        rig.Vault.Store[old] = new string('1', 64);

        rig.Start_();
        await rig.WaitUntilAsync(() => rig.Vault.Deleted.Contains(old));

        Assert.DoesNotContain(old, rig.Vault.Store.Keys);
        Assert.Contains(PeriodKeyName(0), rig.Vault.Store.Keys);
    }

    [Fact]
    public async Task RunAsync_ExpiredPeriodKeyAndNoSession_LeavesItInTheStore()
    {
        var old = "phone-vault/2000-w01";
        using var rig = new ListenerRig(vaultSession: false);
        rig.Vault.Store[old] = new string('1', 64);

        rig.Start_();
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);

        Assert.Empty(rig.Vault.Deleted);
        Assert.Contains(old, rig.Vault.Store.Keys);
    }

    [Fact]
    public async Task RunAsync_GrantAndSessionReadsBothFailAtStart_MakesNoKeyAndOverwritesNone()
    {
        using var rig = new ListenerRig(vaultSession: true);
        rig.Vault.GrantMissing = true;
        rig.Vault.SessionReadFails = true;

        rig.Start_();
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);

        Assert.Empty(rig.Vault.Writes);
        Assert.Equal(new string('7', 64), rig.Vault.Store[PeriodKeyName(0)]);
    }
}

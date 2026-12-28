#pragma warning disable xUnit1051
using System.Diagnostics;
using Dg.Phone.Cli;
using Dg.Phone.Crypto;
using Dg.Phone.Keys;
using Dg.Phone.Listener;
using Dg.Phone.Store;
using Dg.Phone.Tests.Keys;
using Dg.Phone.Tests.Listener;
using Dg.Phone.Tests.Receive;
using Dg.Phone.Tests.Store.Schema;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Tests.Cli;

public sealed class PhoneEligibilityDbUpgradeTests : IDisposable
{
    private const string BunAccepts = """
        import { join } from "node:path";
        import { PhoneDb } from "__DB_MODULE__";
        const dir = process.argv[2];
        const db = PhoneDb.openAt(join(dir, "phone.db"), dir, () => 1_800_000_000);
        const stored = db.getKey("default");
        db.insertContact({ npub: "npub1interop", handle: "interop", relays: "[]", key_id: "default", added_at: 1_800_000_000, via: "invite", origin_npub: null, runtime: null });
        db.addMessage({ id: "m1", direction: "in", ts: 1_800_000_000, sender: "npub1interop", contact: "npub1interop", text: "hello", call: 0, ext: "agent", peer_ext: "peer" });
        const found = db.recentMessages(50).some((row) => row.id === "m1");
        db.close();
        if (stored?.in_store !== 1 || !found) process.exit(3);
        """;

    private readonly PhoneHomeRig _home = new(database: false);

    public void Dispose() => _home.Dispose();

    private static string StoreName => KeyStore.CredentialName("default");

    private void SeedBunMade(string name, bool realContactsOnly = false)
    {
        Directory.CreateDirectory(_home.Paths.PhoneRoot);
        using var connection = SchemaRig.Raw(PhoneDb.PathIn(_home.Paths), SqliteOpenMode.ReadWriteCreate);
        foreach (var statement in SchemaRig.Case(name).GetProperty("seed").EnumerateArray())
            SchemaRig.Exec(connection, statement.GetString()!);
        if (realContactsOnly)
            SchemaRig.Exec(connection, "DELETE FROM contacts");
        SchemaRig.Exec(connection, "INSERT OR REPLACE INTO settings (key, value) VALUES ('number_key', '\"default\"')");
        SchemaRig.Exec(connection, $"INSERT OR REPLACE INTO settings (key, value) VALUES ('relays', '[\"{ListenerRig.RelayUrl}\"]')");
        SchemaRig.Exec(connection, "INSERT OR REPLACE INTO settings (key, value) VALUES ('roster', 'false')");
    }

    private long UserVersion()
    {
        using var connection = SchemaRig.Raw(PhoneDb.PathIn(_home.Paths), SqliteOpenMode.ReadOnly);
        return SchemaRig.Scalar(connection, "PRAGMA user_version");
    }

    [Fact]
    public void ReadFacts_CommittedChangeInTheWalBehindASymlink_IsSeen()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symlinks need privileges on Windows");
        SeedBunMade("from-9");
        var real = PhoneDb.PathIn(_home.Paths);
        using var live = SchemaRig.Raw(real, SqliteOpenMode.ReadWrite);
        SchemaRig.Exec(live, "PRAGMA journal_mode = WAL");
        SchemaRig.Exec(live, "PRAGMA wal_autocheckpoint = 0");
        SchemaRig.Exec(live, "PRAGMA user_version = 11");
        var link = Path.Combine(Directory.CreateDirectory(Path.Combine(_home.Paths.PhoneRoot, "linked")).FullName, "phone.db");
        File.CreateSymbolicLink(link, real);

        Assert.Equal(11, PhoneEligibility.ReadFacts(link)?.Version);
    }

    [Theory]
    [InlineData("from-7")]
    [InlineData("from-9")]
    public void Check_BunMadeHomeBelowVersionTen_IsEligibleAndTheProbeChangesNothing(string name)
    {
        SeedBunMade(name);
        var before = _home.Snapshot();

        var home = PhoneEligibility.Check(_home.Env);

        Assert.NotNull(home);
        Assert.Equal(before, _home.Snapshot());
    }

    [Fact]
    public async Task Listener_BunMadeVersionSevenHome_StartsAndLeavesAVersionTenDatabase()
    {
        SeedBunMade("from-7", realContactsOnly: true);
        Assert.NotNull(PhoneEligibility.Check(_home.Env));
        using var rig = new ListenerRig(hook: false, vaultKeys: false);
        var me = Person.New();
        var credentials = new MemoryCredentials();
        credentials.Set(StoreName, Nip19.EncodeNsec(me.Secret));
        using var db = PhoneListenCommand.OpenDb(_home.Paths)!;
        Assert.True(PhoneListenCommand.Eligible(db, _home.Paths));
        using var stop = new CancellationTokenSource();

        var run = new ListenerRunner(
            rig.Options() with { Paths = _home.Paths, Db = db, Keys = new KeyStore(db, credentials) }
        ).RunAsync(stop.Token);
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);
        var started = File.Exists(PidFile.PathIn(_home.Paths));
        await stop.CancelAsync();
        await run.WaitAsync(TimeSpan.FromSeconds(20));

        Assert.True(started);
        Assert.Equal(PhoneDb.SchemaVersion, UserVersion());
    }

    [Fact]
    public async Task OpenAt_BunMadeVersionSevenHome_IsAcceptedByTheBunPhoneDb()
    {
        var bun = PhoneSchemaBunInteropTests.FindBun();
        Assert.SkipWhen(bun is null, "bun is not installed");
        SeedBunMade("from-7");
        using (var db = Assert.IsType<Opened>(PhoneDb.OpenAt(PhoneDb.PathIn(_home.Paths), _home.Paths.PhoneRoot, TimeProvider.System)).Db)
            Assert.Equal(PhoneDb.SchemaVersion, UserVersion());
        var script = Path.Combine(_home.Root, "accept.ts");
        await File.WriteAllTextAsync(script, BunAccepts.Replace("__DB_MODULE__", PhoneSchemaBunInteropTests.DbModule(), StringComparison.Ordinal));
        var info = new ProcessStartInfo(bun!) { UseShellExecute = false, WorkingDirectory = _home.Root };
        foreach (var arg in new[] { "run", script, _home.Paths.PhoneRoot })
            info.ArgumentList.Add(arg);
        using var child = Process.Start(info)!;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        try
        {
            await child.WaitForExitAsync(timeout.Token);
        }
        catch (OperationCanceledException)
        {
            child.Kill(entireProcessTree: true);
            throw;
        }

        Assert.Equal(0, child.ExitCode);
    }

    [Fact]
    public void Open_HomeWithNoDatabase_CreatesTheFileOnlyWhenTheVerbOpensIt()
    {
        Assert.NotNull(PhoneEligibility.Check(_home.Env));
        Assert.False(File.Exists(PhoneDb.PathIn(_home.Paths)));

        using var db = Assert.IsType<Opened>(PhoneDb.Open(_home.Paths, TimeProvider.System)).Db;

        Assert.Equal(PhoneDb.SchemaVersion, UserVersion());
    }

    [Fact]
    public void Check_HomeWithALegacyPhoneFolder_StaysNotNativeOnABelowTenDatabase()
    {
        SeedBunMade("from-7");
        Directory.CreateDirectory(Path.Combine(_home.Paths.LegacyHome, "phone"));

        Assert.Null(PhoneEligibility.Check(_home.Env));
    }
}

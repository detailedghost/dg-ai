using Dg.Core.Paths;
using Dg.Daemon.Crypto;
using Dg.Daemon.DgDb;
using Dg.Daemon.Errors;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.DgDb;
using Dg.Daemon.Tests.Rig;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Serve;

public sealed class KeychainUnreachableServeTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);

    [Fact]
    public async Task Serve_RecordedKeychainKeyWhenTheServiceIsUnreachable_ExitsSixtyNineAndDoesNotMint()
    {
        var keychain = new FakeKeychain(null);
        await using var run = new ServeRun(start: false, tweak: env => env["DG_KEY_SOURCE"] = "keychain");
        var paths = DgPaths.Resolve(DgPathSeams.Current(run.Env)).GetOrThrow();
        var opened = Assert.IsType<StoreOpened>(StoreBootstrap.Open(paths, new StoreSeams(run.Env) { Keychain = keychain }));
        var recorded = opened.Meta.KeyId;
        Assert.Equal("keychain", opened.Meta.KeySource);
        opened.Interpreter.Dispose();
        SqliteConnection.ClearAllPools();
        var blocked = new FakeKeychain(null, new FakeKeychainOptions { LookupUnreachable = true });
        run.UseStore(new StoreSeams(run.Env) { Keychain = blocked });
        run.UseKeychainRetryDelays();

        run.Start();
        var exit = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(DaemonExitCodes.KeychainUnreachable, exit);
        Assert.Contains(KeychainUnreachableException.Text("keychain", recorded), run.Stderr, StringComparison.Ordinal);
        Assert.DoesNotContain("no resolvable candidate matches", run.Stderr, StringComparison.Ordinal);
        Assert.False(File.Exists(paths.KeyPath));
        Assert.Empty(blocked.Stored);
        Assert.Equal(0, blocked.Count("store"));
        var recordedFailure = DaemonStartFailure.Read(paths);
        Assert.NotNull(recordedFailure);
        Assert.Equal(DaemonExitCodes.KeychainUnreachable, recordedFailure.Value.ExitCode);
        Assert.Contains(KeychainUnreachableException.Lead, recordedFailure.Value.Message, StringComparison.Ordinal);
        Assert.Null(run.PidFileNow());
        using var raw = RawDb.Open(paths.DbPath);
        Assert.Equal("s:" + recorded, RawDb.Rows(raw, "SELECT key_id FROM crypto_meta")[0]["key_id"]);
    }

    [Fact]
    public async Task Serve_KeychainAgeIdentityWhenTheServiceIsUnreachable_ExitsSixtyNineAndDoesNotReadTheFile()
    {
        await using var run = new ServeRun(start: false);
        var paths = DgPaths.Resolve(DgPathSeams.Current(run.Env)).GetOrThrow();
        DgDbFile.MakeLive(paths.DgDbPath);
        Directory.CreateDirectory(paths.StateDir);
        File.WriteAllText(Path.Combine(paths.StateDir, AgeIdentityReader.KeychainMarkName), "in keychain\n");
        var identityFile = Path.Combine(paths.StateDir, AgeIdentityReader.FileName);
        File.WriteAllText(identityFile, "not-an-identity\n");
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(identityFile, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        SqliteConnection.ClearAllPools();
        var blocked = new FakeKeychain(null, new FakeKeychainOptions { LookupUnreachable = true });
        run.UseStore(new StoreSeams(run.Env) { IdentityBackendFor = _ => blocked });
        run.UseKeychainRetryDelays();

        run.Start();
        var exit = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(DaemonExitCodes.KeychainUnreachable, exit);
        Assert.Contains("the OS keychain holds the age identity but cannot be reached", run.Stderr, StringComparison.Ordinal);
        Assert.Contains("dg will not make a new key", run.Stderr, StringComparison.Ordinal);
        Assert.Equal("not-an-identity\n", File.ReadAllText(identityFile));
        Assert.Null(run.PidFileNow());
        var recordedFailure = DaemonStartFailure.Read(paths);
        Assert.Equal(DaemonExitCodes.KeychainUnreachable, recordedFailure?.ExitCode);
    }

    [Fact]
    public async Task Serve_KeychainThatUnlocksOnTheRetry_StartsAndNeverStoresAReplacement()
    {
        var keychain = new FakeKeychain(null);
        await using var run = new ServeRun(start: false, tweak: env => env["DG_KEY_SOURCE"] = "keychain");
        var paths = DgPaths.Resolve(DgPathSeams.Current(run.Env)).GetOrThrow();
        var opened = Assert.IsType<StoreOpened>(StoreBootstrap.Open(paths, new StoreSeams(run.Env) { Keychain = keychain }));
        opened.Interpreter.Dispose();
        SqliteConnection.ClearAllPools();
        var secret = Assert.Single(keychain.Stored);
        var flaky = new FakeKeychain(secret, new FakeKeychainOptions { Reads = [KeychainLookup.Unreachable] });
        run.UseStore(new StoreSeams(run.Env) { Keychain = flaky });
        run.UseKeychainRetryDelays(TimeSpan.FromMilliseconds(1));

        run.Start();
        var handle = await run.WaitForPidFileAsync();

        Assert.True(handle.Port > 0);
        Assert.Empty(flaky.Stored);
        Assert.Equal(0, flaky.Count("store"));
        Assert.Null(DaemonStartFailure.Read(paths));
        Assert.Equal(0, await run.SignalAndWaitAsync());
    }

    [Fact]
    public async Task Serve_KeychainThatDropsOutBeforeTheCredentialsOpen_RetriesAndStarts()
    {
        var keychain = new FakeKeychain(null);
        await using var run = new ServeRun(start: false, tweak: env => env["DG_KEY_SOURCE"] = "keychain");
        var paths = DgPaths.Resolve(DgPathSeams.Current(run.Env)).GetOrThrow();
        var opened = Assert.IsType<StoreOpened>(StoreBootstrap.Open(paths, new StoreSeams(run.Env) { Keychain = keychain }));
        opened.Interpreter.Dispose();
        SqliteConnection.ClearAllPools();
        var secret = Assert.Single(keychain.Stored);
        var flaky = new FakeKeychain(secret, new FakeKeychainOptions { Reads = [KeychainLookup.Found(secret), KeychainLookup.Unreachable] });
        run.UseStore(new StoreSeams(run.Env) { Keychain = flaky });
        run.UseKeychainRetryDelays(TimeSpan.FromMilliseconds(1));

        run.Start();
        var handle = await run.WaitForPidFileAsync();

        Assert.True(handle.Port > 0);
        Assert.Equal(0, flaky.Count("store"));
        Assert.Equal(0, await run.SignalAndWaitAsync());
    }

    [Fact]
    public async Task Serve_FourStartsWithTheKeychainUnreachable_LeaveTheBreakerClosed()
    {
        using var rig = new BreakerRig();
        rig.Env["DG_KEY_SOURCE"] = "keychain";
        var opened = Assert.IsType<StoreOpened>(StoreBootstrap.Open(rig.Paths, new StoreSeams(rig.Env) { Keychain = new FakeKeychain(null) }));
        opened.Interpreter.Dispose();
        SqliteConnection.ClearAllPools();
        rig.Store = new StoreSeams(rig.Env) { Keychain = new FakeKeychain(null, new FakeKeychainOptions { LookupUnreachable = true }) };

        for (var attempt = 0; attempt < 4; attempt++)
        {
            var run = await rig.RunToExitAsync(new InMemoryHttpHost());

            Assert.Equal(DaemonExitCodes.KeychainUnreachable, run.Exit);
            rig.Clock.Advance(TimeSpan.FromMinutes(1));
        }

        var (starts, open) = rig.Read();
        Assert.Empty(starts);
        Assert.False(open);
    }

    [Fact]
    public void ExitCodeOf_PlainRefusalAndADekFailure_StayGeneralFailure()
    {
        Assert.Equal(
            DaemonExitCodes.GeneralFailure,
            DaemonServe.ExitCodeOf(new KeyResolutionRefusedException("file", "k-1", []))
        );
        Assert.Equal(DaemonExitCodes.GeneralFailure, DaemonServe.ExitCodeOf(new DekUnavailableException("age decrypt failed")));
        Assert.Equal(
            DaemonExitCodes.KeychainUnreachable,
            DaemonServe.ExitCodeOf(new DekUnavailableException("the OS keychain holds the age identity but cannot be reached", keychainUnreachable: true))
        );
    }
}

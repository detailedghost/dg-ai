using System.Net;
using System.Net.Sockets;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using Dg.Core.Abstractions;
using Dg.Daemon.Gate;
using Dg.Daemon.Tests.DgDb;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Serve;

[SupportedOSPlatform("linux")]
[SupportedOSPlatform("macos")]
public sealed class DgDbServeTests
{
    private static readonly TimeSpan Minute = TimeSpan.FromMinutes(1);
    private const string UnwrapFailure = "dg daemon: cannot open the dg.db data key: age decrypt failed: the age identity does not match any recipient\n";

    private static void Posix() => Assert.SkipWhen(OperatingSystem.IsWindows(), "the identity file mode needs POSIX");

    private static void PortIsFree(int port)
    {
        using var probe = new TcpListener(IPAddress.Loopback, port);
        probe.Start();
    }

    private static void Live(IDictionary<string, string?> env, string root, bool makeFile = true, string seed = "a")
    {
        var paths = DgDbFile.PathsFor((IReadOnlyDictionary<string, string?>)env);
        if (makeFile)
            DgDbFile.MakeLive(paths.DgDbPath, AgeVectors.Get("typage-one").File);
        var identity = Path.Combine(root, "age-identity.key");
        File.WriteAllText(identity, AgeVectors.IdentityLine(AgeVectors.Seed(seed)) + "\n");
        File.SetUnixFileMode(identity, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        var empty = Directory.CreateDirectory(Path.Combine(root, "no-programs")).FullName;
        env.Remove("DG_AGE_DIR");
        env["DG_AGE_IDENTITY"] = identity;
        env["PATH"] = empty;
        SqliteConnection.ClearAllPools();
    }

    [Fact]
    public async Task Serve_LiveHomeWhoseDataKeyCannotBeUnwrapped_EndsWithExit1AndTheDataKeyLineAndBindsNothing()
    {
        Posix();
        await using var run = new ServeRun(start: false);
        Live(run.Env, run.Root, seed: "c");

        run.Start();
        var exit = await run.Exit.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        Assert.Equal(1, exit);
        Assert.Equal(UnwrapFailure, run.Stderr);
        Assert.False(File.Exists(run.PidPath));
        PortIsFree(run.Port);
    }

    [Fact]
    public async Task Serve_LiveHomeWithNoIdentity_EndsWithExit1AndTheNoIdentityLine()
    {
        Posix();
        await using var run = new ServeRun(start: false);
        Live(run.Env, run.Root);
        run.Env.Remove("DG_AGE_IDENTITY");
        run.Env["DG_AGE_IDENTITY"] = Path.Combine(run.Root, "missing.key");

        run.Start();
        var exit = await run.Exit.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        Assert.Equal(1, exit);
        Assert.Equal(
            "dg daemon: cannot open the dg.db data key: " + AgeTestKit.Expand(AgeTestKit.Identity.At("identity").Text("envMissing"), Path.Combine(run.Root, "missing.key")) + "\n",
            run.Stderr
        );
        Assert.False(File.Exists(run.PidPath));
    }

    [Fact]
    public async Task Serve_ThreeStartsInsideTenMinutesWithAnUnreachableIdentity_LeaveTheBreakerClosedAndEachPrintTheLine()
    {
        Posix();
        using var rig = new BreakerRig();
        Live(rig.Env, rig.Root, seed: "c");

        for (var attempt = 0; attempt < 4; attempt++)
        {
            var run = await rig.RunToExitAsync(new InMemoryHttpHost());

            Assert.Equal(1, run.Exit);
            Assert.NotEqual(ExitCodes.NotNative, run.Exit);
            Assert.Equal(UnwrapFailure, run.Stderr);
            rig.Clock.Advance(Minute);
        }

        var (starts, open) = rig.Read();
        Assert.Empty(starts);
        Assert.False(open);
        Assert.False(File.Exists(rig.Paths.PidPath));
    }

    [Fact]
    public async Task Serve_DataKeyFailureOnAHomeWithTwoEarlierFailedStarts_KeepsThoseTwoAndAddsNone()
    {
        Posix();
        using var rig = new BreakerRig();
        Live(rig.Env, rig.Root, seed: "c");
        rig.Seed(open: false, rig.Clock.NowMs - 2 * 60_000, rig.Clock.NowMs - 60_000);

        var run = await rig.RunToExitAsync(new InMemoryHttpHost());

        Assert.Equal(1, run.Exit);
        var (starts, open) = rig.Read();
        Assert.Equal([rig.Clock.NowMs - 2 * 60_000, rig.Clock.NowMs - 60_000], starts);
        Assert.False(open);
    }

    [Fact]
    public async Task Serve_CredDomainAboveTheSupportedVersion_EndsWithExit1AndTheForwardOnlyText()
    {
        Posix();
        await using var run = new ServeRun(start: false);
        var paths = DgDbFile.PathsFor(run.Env);
        DgDbFile.Create(paths.DgDbPath, credVersion: 2);
        DgDbFile.SetMeta(paths.DgDbPath, "dek_wrapped", "x'01'");
        DgDbFile.SetMeta(paths.DgDbPath, "cred_live", "1");
        Live(run.Env, run.Root, makeFile: false);

        run.Start();
        var exit = await run.Exit.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: dg.db domain \"cred\" is at version 2, newer than this build supports (1); upgrade dg\n", run.Stderr);
        Assert.False(File.Exists(run.PidPath));
    }

    [Fact]
    public async Task Serve_CoreDomainAboveTheBuildVersion_EndsWithExit1AndTheForwardOnlyText()
    {
        Posix();
        await using var run = new ServeRun(start: false);
        var paths = DgDbFile.PathsFor(run.Env);
        DgDbFile.MakeLive(paths.DgDbPath);
        DgDbFile.Sql(paths.DgDbPath, "UPDATE schema_migrations SET version = 2 WHERE domain = 'core'");
        Live(run.Env, run.Root, makeFile: false);

        run.Start();
        var exit = await run.Exit.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: dg.db domain \"core\" is at version 2, newer than this build supports (1); upgrade dg\n", run.Stderr);
        Assert.False(File.Exists(run.PidPath));
    }

    [Fact]
    public async Task Serve_LiveHome_ServesAfterOneInProcessUnwrapAndNeverMakesCredentialsDb()
    {
        Posix();
        using var rig = new BreakerRig();
        Live(rig.Env, rig.Root);

        var run = await rig.RunUntilReadyThenStopAsync();

        Assert.Equal(0, run.Exit);
        Assert.DoesNotContain("data key", run.Stderr, StringComparison.Ordinal);
        Assert.False(File.Exists(rig.Paths.CredentialsDbPath));
    }

    [Fact]
    public async Task Serve_HomeWithADgDbThatIsNotLive_ServesFromCredentialsDbAndLeavesDgDbUnchanged()
    {
        Posix();
        using var rig = new BreakerRig();
        DgDbFile.Create(rig.Paths.DgDbPath);
        DgDbFile.SetMeta(rig.Paths.DgDbPath, "dek_wrapped", "x'01'");
        Live(rig.Env, rig.Root, makeFile: false);
        var before = Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(rig.Paths.DgDbPath)));
        var files = Directory.GetFiles(rig.Paths.StateDir, "dg.db*").Order().ToArray();

        var run = await rig.RunUntilReadyThenStopAsync();

        Assert.Equal(0, run.Exit);
        Assert.True(File.Exists(rig.Paths.CredentialsDbPath));
        Assert.Equal(before, Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(rig.Paths.DgDbPath))));
        Assert.Equal(files, Directory.GetFiles(rig.Paths.StateDir, "dg.db*").Order().ToArray());
    }

    [Fact]
    public async Task Serve_HomeWithNoDgDb_ServesFromCredentialsDbAndMakesNoDgDb()
    {
        using var rig = new BreakerRig();

        var run = await rig.RunUntilReadyThenStopAsync();

        Assert.Equal(0, run.Exit);
        Assert.True(File.Exists(rig.Paths.CredentialsDbPath));
        Assert.False(File.Exists(rig.Paths.DgDbPath));
    }

    [Fact]
    public async Task Serve_CorruptLiveHomeWhoseCredDomainIsNotSetUp_EndsWithExit1AndTheNoSchemaLine()
    {
        Posix();
        await using var run = new ServeRun(start: false);
        var paths = DgDbFile.PathsFor(run.Env);
        DgDbFile.Create(paths.DgDbPath, cred: false);
        DgDbFile.SetMeta(paths.DgDbPath, "dek_wrapped", "x'01'");
        DgDbFile.SetMeta(paths.DgDbPath, "cred_live", "1");
        Live(run.Env, run.Root, makeFile: false);

        run.Start();
        var exit = await run.Exit.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: dg.db is marked live but its \"cred\" domain is not set up\n", run.Stderr);
        Assert.False(File.Exists(run.PidPath));
    }
}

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
    private const string UnwrapFailure = "dg daemon: cannot open the dg.db data key: age decrypt failed: no identity matched any of the recipients\n";

    private static void Posix() => Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake age is a POSIX shell script");

    private static void PortIsFree(int port)
    {
        using var probe = new TcpListener(IPAddress.Loopback, port);
        probe.Start();
    }

    private static void Live(IDictionary<string, string?> env, string root, FakeTool age, bool makeFile = true)
    {
        var paths = DgDbFile.PathsFor((IReadOnlyDictionary<string, string?>)env);
        if (makeFile)
            DgDbFile.MakeLive(paths.DgDbPath);
        var identity = Path.Combine(root, "age-identity.key");
        File.WriteAllText(identity, AgeTestKit.IdentityLine() + "\n");
        File.SetUnixFileMode(identity, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        env["DG_AGE_DIR"] = age.Directory;
        env["DG_AGE_IDENTITY"] = identity;
        env["PATH"] = $"/usr/bin{Path.PathSeparator}/bin";
        SqliteConnection.ClearAllPools();
    }

    [Fact]
    public async Task Serve_LiveHomeWhoseDataKeyCannotBeUnwrapped_EndsWithExit1AndTheDataKeyLineAndBindsNothing()
    {
        Posix();
        using var age = new FakeTool("age", AgeTestKit.Failing);
        await using var run = new ServeRun(start: false);
        Live(run.Env, run.Root, age);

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
        using var age = new FakeTool("age", AgeTestKit.Unwrapping);
        await using var run = new ServeRun(start: false);
        Live(run.Env, run.Root, age);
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
        using var age = new FakeTool("age", AgeTestKit.Failing);
        using var rig = new BreakerRig();
        Live(rig.Env, rig.Root, age);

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
        using var age = new FakeTool("age", AgeTestKit.Failing);
        using var rig = new BreakerRig();
        Live(rig.Env, rig.Root, age);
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
        using var age = new FakeTool("age", AgeTestKit.Unwrapping);
        await using var run = new ServeRun(start: false);
        var paths = DgDbFile.PathsFor(run.Env);
        DgDbFile.Create(paths.DgDbPath, credVersion: 2);
        DgDbFile.SetMeta(paths.DgDbPath, "dek_wrapped", "x'01'");
        DgDbFile.SetMeta(paths.DgDbPath, "cred_live", "1");
        Live(run.Env, run.Root, age, makeFile: false);

        run.Start();
        var exit = await run.Exit.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: dg.db domain \"cred\" is at version 2, newer than this build supports (1); upgrade dg\n", run.Stderr);
        Assert.False(File.Exists(run.PidPath));
        Assert.Equal("", age.Argv);
    }

    [Fact]
    public async Task Serve_CoreDomainAboveTheBuildVersion_EndsWithExit1AndTheForwardOnlyText()
    {
        Posix();
        using var age = new FakeTool("age", AgeTestKit.Unwrapping);
        await using var run = new ServeRun(start: false);
        var paths = DgDbFile.PathsFor(run.Env);
        DgDbFile.MakeLive(paths.DgDbPath);
        DgDbFile.Sql(paths.DgDbPath, "UPDATE schema_migrations SET version = 2 WHERE domain = 'core'");
        Live(run.Env, run.Root, age, makeFile: false);

        run.Start();
        var exit = await run.Exit.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: dg.db domain \"core\" is at version 2, newer than this build supports (1); upgrade dg\n", run.Stderr);
        Assert.False(File.Exists(run.PidPath));
    }

    [Fact]
    public async Task Serve_LiveHome_ServesAfterOneAgeUnwrapAndNeverMakesCredentialsDb()
    {
        Posix();
        using var age = new FakeTool("age", AgeTestKit.Unwrapping);
        using var rig = new BreakerRig();
        Live(rig.Env, rig.Root, age);

        var run = await rig.RunUntilReadyThenStopAsync();

        Assert.Equal(0, run.Exit);
        Assert.DoesNotContain("data key", run.Stderr, StringComparison.Ordinal);
        Assert.StartsWith("-d\n-i\n-\n", age.Argv, StringComparison.Ordinal);
        Assert.Equal(1, age.Argv.Split('\n', StringSplitOptions.RemoveEmptyEntries).Count(line => line == "-d"));
        Assert.False(File.Exists(rig.Paths.CredentialsDbPath));
    }

    [Fact]
    public async Task Serve_HomeWithADgDbThatIsNotLive_ServesFromCredentialsDbAndLeavesDgDbUnchanged()
    {
        Posix();
        using var age = new FakeTool("age", AgeTestKit.Unwrapping);
        using var rig = new BreakerRig();
        DgDbFile.Create(rig.Paths.DgDbPath);
        DgDbFile.SetMeta(rig.Paths.DgDbPath, "dek_wrapped", "x'01'");
        Live(rig.Env, rig.Root, age, makeFile: false);
        var before = Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(rig.Paths.DgDbPath)));
        var files = Directory.GetFiles(rig.Paths.StateDir, "dg.db*").Order().ToArray();

        var run = await rig.RunUntilReadyThenStopAsync();

        Assert.Equal(0, run.Exit);
        Assert.Equal("", age.Argv);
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
        using var age = new FakeTool("age", AgeTestKit.Unwrapping);
        await using var run = new ServeRun(start: false);
        var paths = DgDbFile.PathsFor(run.Env);
        DgDbFile.Create(paths.DgDbPath, cred: false);
        DgDbFile.SetMeta(paths.DgDbPath, "dek_wrapped", "x'01'");
        DgDbFile.SetMeta(paths.DgDbPath, "cred_live", "1");
        Live(run.Env, run.Root, age, makeFile: false);

        run.Start();
        var exit = await run.Exit.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: dg.db is marked live but its \"cred\" domain is not set up\n", run.Stderr);
        Assert.False(File.Exists(run.PidPath));
    }
}

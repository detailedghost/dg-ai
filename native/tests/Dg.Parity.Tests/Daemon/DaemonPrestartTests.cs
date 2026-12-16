using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text.Json;
using Dg.Parity.Tests.Harness;

namespace Dg.Parity.Tests.Daemon;

public sealed class DaemonPrestartTests
{
    private static readonly string[] OneShot = ["daemon __prestart"];

    private static void Linux() => Assert.SkipUnless(OperatingSystem.IsLinux(), "the harness needs /proc and a POSIX shell shim");

    private static void PortIsFree(int port)
    {
        using var probe = new TcpListener(IPAddress.Loopback, port);
        probe.Start();
    }

    private static async Task<bool> HealthyAsync(int port)
    {
        using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(5) };
        using var request = new HttpRequestMessage(HttpMethod.Get, $"http://127.0.0.1:{port}/healthz");
        request.Headers.Host = $"127.0.0.1:{port}";
        try
        {
            using var response = await client.SendAsync(request, TestContext.Current.CancellationToken);
            return response.IsSuccessStatusCode;
        }
        catch (HttpRequestException)
        {
            return false;
        }
    }

    private static JsonElement ReadStamp(NativeHome home) => JsonDocument.Parse(File.ReadAllText(home.StampPath)).RootElement;

    [Fact]
    public async Task Serve_FreshHome_RunsTheOneShotOnceWritesTheStampAndServesAsTheNativeBinary()
    {
        Linux();
        using var home = new NativeHome();
        var port = NativeHome.FreePort();

        var daemon = home.Start(port);
        var handle = await daemon.WaitForPidFileAsync(home.Paths.PidPath);

        Assert.Equal(OneShot, home.ShimCalls);
        Assert.Equal(handle.GetProperty("pid").GetInt32(), daemon.ProcessId);
        Assert.Equal(Path.GetFullPath(daemon.Install), daemon.ExePath());
        Assert.True(await HealthyAsync(port));
        Assert.Equal(JsonValueKind.Number, ReadStamp(home).GetProperty("schema").ValueKind);
    }

    [Fact]
    public async Task Serve_SecondStartOfAStampedHome_MakesNoCoreCall()
    {
        Linux();
        using var home = new NativeHome();
        var first = home.Start(NativeHome.FreePort());
        await first.WaitForPidFileAsync(home.Paths.PidPath);
        await first.StopAsync();

        var second = home.Start(NativeHome.FreePort());
        await second.WaitForPidFileAsync(home.Paths.PidPath);

        Assert.Equal(OneShot, home.ShimCalls);
    }

    [Fact]
    public async Task Serve_FreshHome_StampVersionEqualsTheVersionOfThePidFile()
    {
        Linux();
        using var home = new NativeHome();
        var daemon = home.Start(NativeHome.FreePort());

        var handle = await daemon.WaitForPidFileAsync(home.Paths.PidPath);

        Assert.Equal(handle.GetProperty("versions").GetProperty("package").GetString(), ReadStamp(home).GetProperty("version").GetString());
    }

    [Fact]
    public async Task Serve_TwoStartsAtTheSameTimeInOneFreshHome_OneDaemonServesTheOneShotRunsOnceAndTheStampIsAlwaysCompleteJson()
    {
        Linux();
        using var home = new NativeHome();
        var port = NativeHome.FreePort();
        using var stop = new CancellationTokenSource();
        var unreadable = new List<string>();
        var reader = Task.Run(async () =>
        {
            while (!stop.IsCancellationRequested)
            {
                try
                {
                    if (File.Exists(home.StampPath))
                        JsonDocument.Parse(File.ReadAllText(home.StampPath)).Dispose();
                }
                catch (JsonException ex)
                {
                    unreadable.Add(ex.Message);
                }
                catch (IOException) { }
                await Task.Delay(1);
            }
        }, TestContext.Current.CancellationToken);

        var first = home.Start(port);
        var second = home.Start(port);
        await Task.WhenAny(first.WaitForPidFileAsync(home.Paths.PidPath), second.WaitForPidFileAsync(home.Paths.PidPath));
        await Task.Delay(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        await stop.CancelAsync();
        await reader;

        Assert.Empty(unreadable);
        Assert.Equal(OneShot, home.ShimCalls);
        Assert.Equal(1, new[] { first, second }.Count(daemon => !daemon.HasExited));
        Assert.True(await HealthyAsync(port));
    }

    [Fact]
    public async Task Serve_HomeWithDatabaseAtVersionTwelve_MigratesToSixteenKeepsTheRowsAndServesAsTheNativeBinary()
    {
        Linux();
        using var home = new NativeHome();
        await home.BuildAsync("schema-v12");
        var daemon = home.Start(NativeHome.FreePort());

        await daemon.WaitForPidFileAsync(home.Paths.PidPath);

        Assert.Equal(Path.GetFullPath(daemon.Install), daemon.ExePath());
        await daemon.StopAsync();
        var described = await home.DescribeAsync();
        Assert.Equal(16, described.GetProperty("userVersion").GetInt32());
        Assert.Equal(["row-12a", "row-12b"], described.GetProperty("sessionIds").EnumerateArray().Select(id => id.GetString()).ToArray());
    }

    [Fact]
    public async Task Serve_StampedHomeWhoseConfigHasNoJobsVersion_RunsTheOneShotAndTheConfigGetsJobsVersionTwo()
    {
        Linux();
        using var home = new NativeHome();
        var first = home.Start(NativeHome.FreePort());
        await first.WaitForPidFileAsync(home.Paths.PidPath);
        await first.StopAsync();
        File.Delete(home.Paths.DaemonConfigPath);
        var second = home.Start(NativeHome.FreePort());

        await second.WaitForPidFileAsync(home.Paths.PidPath);

        Assert.Equal(["daemon __prestart", "daemon __prestart"], home.ShimCalls);
        Assert.Equal(2, (await home.DescribeAsync()).GetProperty("jobsVersion").GetInt32());
    }

    [Fact]
    public async Task Serve_HomeWithUnmovedJobsAndAServicesKey_MovesBothIntoJobs()
    {
        Linux();
        using var home = new NativeHome();
        await home.BuildAsync("unmoved-jobs");
        var daemon = home.Start(NativeHome.FreePort());
        await daemon.WaitForPidFileAsync(home.Paths.PidPath);
        await daemon.StopAsync();

        var described = await home.DescribeAsync();

        Assert.Equal(["legacy-svc", "nightly-report"], described.GetProperty("jobNames").EnumerateArray().Select(name => name.GetString()).ToArray());
        Assert.Equal(2, described.GetProperty("jobsVersion").GetInt32());
    }

    [Fact]
    public async Task Serve_HomeWithAStoredCredentialAndSessionFiles_KeepsThemReadableAfterTheFirstNativeStart()
    {
        Linux();
        using var home = new NativeHome();
        await home.BuildAsync("credentials");
        var daemon = home.Start(NativeHome.FreePort());
        await daemon.WaitForPidFileAsync(home.Paths.PidPath);
        await daemon.StopAsync();

        var described = await home.DescribeAsync();

        Assert.Equal("legacy-fixture-credential-value", described.GetProperty("credential").GetString());
    }

    [Fact]
    public async Task Serve_KeyInTheLegacyKeychainSlot_MovesItAndAnExistingEncryptedRowStillDecrypts()
    {
        Linux();
        using var home = new NativeHome();
        var accounts = JsonDocument.Parse(await home.BunAsync("keychain", home.DgHome, home.KeychainDir)).RootElement;
        var legacy = Path.Combine(home.KeychainDir, accounts.GetProperty("legacy").GetString()!);
        var current = Path.Combine(home.KeychainDir, accounts.GetProperty("current").GetString()!);
        var key = File.ReadAllText(legacy);
        var daemon = home.Start(NativeHome.FreePort(), keySource: "keychain");

        await daemon.WaitForPidFileAsync(home.Paths.PidPath);
        await daemon.StopAsync();

        Assert.Equal(key, File.ReadAllText(current));
        Assert.False(File.Exists(legacy));
        var described = await home.DescribeAsync(home.KeychainDir);
        Assert.Equal("legacy-fixture-session-token-kc-1", described.GetProperty("sessionTokens").GetProperty("kc-1").GetString());
    }

    [Fact]
    public async Task Serve_BlockedLayoutOnAHomeWithNoStamp_ExitsSeventyEightPrintsTheBlockTextOnceWritesNoPidFileAndLeavesThePortFree()
    {
        Linux();
        using var home = new NativeHome();
        var paths = home.Paths;
        var legacy = Path.Combine(paths.LegacyHome, "daemon");
        foreach (var folder in new[] { legacy, paths.DaemonDir })
        {
            Directory.CreateDirectory(folder);
            File.WriteAllText(Path.Combine(folder, "key"), "k");
        }
        var port = NativeHome.FreePort();

        var daemon = home.Start(port);
        var exit = await daemon.ExitAsync();

        var text = $"dg: two daemon folders hold data: {legacy} and {paths.DaemonDir}. dg does not choose one and does not merge them. Move the folder that you do not want to a different name, then run the command again";
        Assert.Equal(78, exit);
        Assert.Equal(1, Occurrences(daemon.Stderr, text));
        Assert.False(File.Exists(paths.PidPath));
        PortIsFree(port);
    }

    [Fact]
    public async Task Serve_StampedHomeWhereALegacyFolderCameBackBesideItsTarget_ExitsSeventyEightWithTheBlockTextOnce()
    {
        Linux();
        using var home = new NativeHome();
        var first = home.Start(NativeHome.FreePort());
        await first.WaitForPidFileAsync(home.Paths.PidPath);
        await first.StopAsync();
        var paths = home.Paths;
        var legacy = Path.Combine(paths.LegacyHome, "daemon");
        Directory.CreateDirectory(legacy);
        File.WriteAllText(Path.Combine(legacy, "key"), "k");
        var port = NativeHome.FreePort();

        var second = home.Start(port);
        var exit = await second.ExitAsync();

        Assert.Equal(78, exit);
        Assert.Equal(1, Occurrences(second.Stderr, "dg: two daemon folders hold data:"));
        Assert.False(File.Exists(paths.PidPath));
        PortIsFree(port);
    }

    [Fact]
    public async Task Serve_LegacyDaemonFolderAndLogsThatCanMove_StartsWithExitZeroAndMovesBothBeforeTheStoreOpens()
    {
        Linux();
        using var home = new NativeHome();
        var paths = home.Paths;
        var legacy = Path.Combine(paths.LegacyHome, "daemon");
        Directory.CreateDirectory(Path.Combine(legacy, "logs"));
        var legacyKey = Path.Combine(legacy, "key");
        File.WriteAllText(
            legacyKey,
            $$"""{"keyBase64":"{{Convert.ToBase64String(new byte[32])}}","keyId":"legacy-key-id","formatVersion":1}"""
        );
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(legacyKey, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        File.WriteAllText(Path.Combine(legacy, "logs", "old.log"), "old line");
        var daemon = home.Start(NativeHome.FreePort());

        await daemon.WaitForPidFileAsync(paths.PidPath);

        Assert.False(Directory.Exists(legacy));
        Assert.False(File.Exists(Path.Combine(paths.DaemonDir, ".moved-over-set-aside")));
        Assert.Equal("old line", File.ReadAllText(Path.Combine(paths.LogDir, "old.log")));
        Assert.False(daemon.HasExited);
    }

    [Fact]
    public async Task Serve_LegacyDaemonFolderWithNoKey_StartsAndMovesTheLogs()
    {
        Linux();
        using var home = new NativeHome();
        var paths = home.Paths;
        var legacy = Path.Combine(paths.LegacyHome, "daemon");
        Directory.CreateDirectory(Path.Combine(legacy, "logs"));
        File.WriteAllText(Path.Combine(legacy, "logs", "old.log"), "old line");
        var daemon = home.Start(NativeHome.FreePort());

        await daemon.WaitForPidFileAsync(paths.PidPath);

        Assert.Equal("old line", File.ReadAllText(Path.Combine(paths.LogDir, "old.log")));
        Assert.False(Directory.Exists(Path.Combine(legacy, "logs")));
    }

    [Fact]
    public async Task Serve_StaleStampAndNoCoreBesideDg_Exits127WithTheCoreLineAndWritesNoPidFile()
    {
        Linux();
        using var home = new NativeHome(withCore: false);
        home.WriteStamp("0.0.1-stale", 15);

        var daemon = home.Start(NativeHome.FreePort());
        var exit = await daemon.ExitAsync();

        Assert.Equal(127, exit);
        Assert.Contains("dg-core", daemon.Stderr, StringComparison.Ordinal);
        Assert.Contains("not found", daemon.Stderr, StringComparison.Ordinal);
        Assert.False(File.Exists(home.Paths.PidPath));
    }

    [Fact]
    public async Task Serve_DatabaseAtSeventeenWithNoStamp_ExitsOneWithTheOneShotTextOnceAndNoPidFile()
    {
        Linux();
        using var home = new NativeHome();
        await home.BunAsync("future", home.DgHome);
        var daemon = home.Start(NativeHome.FreePort());
        var exit = await daemon.ExitAsync();

        Assert.Equal(1, exit);
        Assert.Equal(1, Occurrences(daemon.Stderr, "database schema user_version 17 is newer than this binary's supported version 16"));
        Assert.False(File.Exists(home.Paths.PidPath));
    }

    [Fact]
    public async Task Serve_LiveDaemonOfAnotherHomeWithNoLoginUnit_IsStoppedBeforeTheBind()
    {
        Linux();
        using var home = new NativeHome(unfenced: true);
        var rivalHome = Path.Combine(home.Root, "rival-dg");
        var port = NativeHome.FreePort();
        var rival = StartBunRival(home, rivalHome, port);
        try
        {
            await WaitHealthyAsync(port);
            var daemon = home.Start(port);

            await daemon.WaitForPidFileAsync(home.Paths.PidPath);

            await rival.WaitForExitAsync(TestContext.Current.CancellationToken).WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);
            Assert.True(rival.HasExited);
            Assert.True(await HealthyAsync(port));
            Assert.Equal(Path.GetFullPath(daemon.Install), daemon.ExePath());
        }
        finally
        {
            if (!rival.HasExited)
                rival.Kill(entireProcessTree: true);
            rival.Dispose();
        }
    }

    [Fact]
    public async Task Serve_StampedHomeWithALegacySourcePath_RunsTheOneShotAtEachStartAndThenServesNatively()
    {
        Linux();
        using var home = new NativeHome();
        var first = home.Start(NativeHome.FreePort());
        await first.WaitForPidFileAsync(home.Paths.PidPath);
        await first.StopAsync();
        Directory.CreateDirectory(Path.Combine(home.Paths.LegacyHome, "demos"));
        File.WriteAllText(Path.Combine(home.Paths.LegacyHome, "demos", "kept.txt"), "kept");
        Directory.CreateDirectory(Path.Combine(home.Paths.CacheDir, "demos"));
        File.WriteAllText(Path.Combine(home.Paths.CacheDir, "demos", "other.txt"), "holds data");
        var calls = home.ShimCalls.Count;

        var second = home.Start(NativeHome.FreePort());
        await second.WaitForPidFileAsync(home.Paths.PidPath);
        await second.StopAsync();
        var third = home.Start(NativeHome.FreePort());
        await third.WaitForPidFileAsync(home.Paths.PidPath);

        Assert.Equal(calls + 2, home.ShimCalls.Count);
        Assert.Equal(Path.GetFullPath(third.Install), third.ExePath());
    }

    [Fact]
    public async Task Serve_StampedHomeWithNoLegacySourcePath_MakesNoCoreCallAtStart()
    {
        Linux();
        using var home = new NativeHome();
        var first = home.Start(NativeHome.FreePort());
        await first.WaitForPidFileAsync(home.Paths.PidPath);
        await first.StopAsync();
        var calls = home.ShimCalls.Count;

        var second = home.Start(NativeHome.FreePort());
        await second.WaitForPidFileAsync(home.Paths.PidPath);

        Assert.Equal(calls, home.ShimCalls.Count);
    }

    [Fact]
    public async Task Serve_CoreChildOutput_GoesToTheErrorStreamAndNeverToStandardOutput()
    {
        Linux();
        using var home = new NativeHome(withCore: false);
        var core = Path.Combine(Path.GetDirectoryName(home.Install)!, "dg-core");
        File.WriteAllText(core, "#!/bin/sh\necho child-stdout-marker\necho child-stderr-marker >&2\nexit 78\n");
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(core, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        var run = await Proc.RunAsync(
            home.Install,
            ["daemon", "serve"],
            home.Env(NativeHome.FreePort()).Where(pair => pair.Value is not null).ToDictionary(pair => pair.Key, pair => pair.Value!),
            Path.GetDirectoryName(home.Install)!,
            "",
            true,
            TimeSpan.FromSeconds(60)
        );

        Assert.Equal(78, run.Exit);
        Assert.Equal("", run.Stdout);
        Assert.Contains("child-stdout-marker", run.Stderr, StringComparison.Ordinal);
        Assert.Contains("child-stderr-marker", run.Stderr, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Run_DaemonPrestartWord_GoesToDgCoreAndNeverRunsNative()
    {
        Linux();
        var host = FrontDoorHost.Shared;
        using var sandbox = new Sandbox();
        var entry = new ParityCase("daemon-prestart-front", ["daemon", "__prestart"], Env: new Dictionary<string, string> { ["DG_DAEMON_NATIVE"] = "1" });
        sandbox.Materialize(entry);

        var run = await Proc.RunAsync(host.WithCore, entry.Argv, sandbox.Env(entry, host, "echo"), sandbox.WorkingDirectory(entry), "", true, TimeSpan.FromSeconds(30));

        Assert.Equal("core argv: [daemon] [__prestart]\ncore stdin:\n", run.Stdout);
        Assert.Equal(0, run.Exit);
    }

    private static int Occurrences(string text, string needle)
    {
        var count = 0;
        for (var at = text.IndexOf(needle, StringComparison.Ordinal); at >= 0; at = text.IndexOf(needle, at + needle.Length, StringComparison.Ordinal))
            count++;
        return count;
    }

    private static async Task WaitHealthyAsync(int port)
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        while (!await HealthyAsync(port))
            await Task.Delay(100, cts.Token);
    }

    private static System.Diagnostics.Process StartBunRival(NativeHome home, string rivalHome, int port)
    {
        var info = new System.Diagnostics.ProcessStartInfo(FrontDoorHost.Shared.Bun)
        {
            UseShellExecute = false,
            WorkingDirectory = Path.Combine(FrontDoorHost.Shared.RepoRoot, "pkg", "dg-daemon"),
        };
        foreach (var arg in new[] { "run", Path.Combine("src", "index.ts"), "serve" })
            info.ArgumentList.Add(arg);
        info.Environment.Clear();
        foreach (var (key, value) in home.Env(port, rivalHome))
            if (value is not null && key != "DG_DAEMON_NATIVE")
                info.Environment[key] = value;
        return System.Diagnostics.Process.Start(info)!;
    }
}

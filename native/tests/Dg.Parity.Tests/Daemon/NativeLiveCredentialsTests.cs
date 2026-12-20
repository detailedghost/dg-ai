using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Dg.Parity.Tests.Harness;
using Dg.Phone.Keys;

namespace Dg.Parity.Tests.Daemon;

/// <summary>The credential store of a live home (<c>cred_live</c> = 1) on the native binary, with a real age and a home that TypeScript made.</summary>
[SupportedOSPlatform("linux")]
[SupportedOSPlatform("macos")]
public sealed partial class NativeLiveCredentialsTests
{
    private const string Value = "fixture-live-credential-7d2b40";
    private const string DataKeyLine = "dg daemon: cannot open the dg.db data key: ";

    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(90);

    private static void Linux() => Assert.SkipUnless(OperatingSystem.IsLinux(), "the harness needs /proc and a POSIX shell");

    private static string AgeText(string key)
    {
        using var json = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(FrontDoorHost.Shared.RepoRoot, "pkg", "common", "fixtures", "dgdb", "age.json")));
        return json.RootElement.GetProperty("texts").GetProperty(key).GetString()!;
    }

    private static string RepoVersion() =>
        VersionPattern().Match(File.ReadAllText(Path.Combine(FrontDoorHost.Shared.RepoRoot, "pkg", "dg-daemon", "package.json"))).Groups[1].Value;

    [GeneratedRegex("\"version\":\\s*\"([^\"]+)\"")]
    private static partial Regex VersionPattern();

    private static string MakeLive(NativeHome home, string ageDir)
    {
        var env = home.Env(0);
        env["DG_AGE_DIR"] = ageDir;
        var made = RealAge.Run(FrontDoorHost.Shared.Bun, [Path.Combine(FrontDoorHost.Shared.RepoRoot, "scripts", "dgdb-parity-home.ts"), "--live", home.DgHome], env);
        Assert.True(made.Code == 0, $"dgdb-parity-home.ts exited {made.Code}: {made.Stderr}");
        using var json = JsonDocument.Parse(made.Stdout);
        Assert.True(json.RootElement.GetProperty("live").GetBoolean());
        var identity = json.RootElement.GetProperty("identityFile").GetString()!;
        Assert.Equal(Path.Combine(home.Paths.StateDir, "identity.agekey"), identity);
        home.Extra["DG_AGE_DIR"] = ageDir;
        home.Extra["DG_AGE_IDENTITY"] = identity;
        return identity;
    }

    private static void Settle(NativeHome home)
    {
        home.WriteStamp(RepoVersion(), 16);
        Directory.CreateDirectory(Path.GetDirectoryName(home.Paths.DaemonConfigPath)!);
        File.WriteAllText(home.Paths.DaemonConfigPath, """{"jobsVersion":2}""");
    }

    private static Dictionary<string, string> EnvOf(NativeHome home, bool native)
    {
        var env = home.Env(NativeHome.FreePort()).Where(pair => pair.Value is not null).ToDictionary(pair => pair.Key, pair => pair.Value!, StringComparer.Ordinal);
        env["DG_DAEMON_NATIVE"] = native ? "1" : "0";
        return env;
    }

    private static Task<RunResult> ServeAsync(NativeHome home, bool native) =>
        Proc.RunAsync(home.Install, ["daemon", "serve"], EnvOf(home, native), Path.GetDirectoryName(home.Install)!, "", true, Limit);

    private static string DataKeyOf(RunResult run) =>
        Assert.Single(run.Stderr.Split('\n', StringSplitOptions.RemoveEmptyEntries), line => line.StartsWith(DataKeyLine, StringComparison.Ordinal));

    private static async Task<NativeDaemonSession> StartAsync(NativeHome home, bool native = true)
    {
        home.Extra["DG_DAEMON_NATIVE"] = native ? "1" : "0";
        var session = await NativeDaemonSession.StartAsync(home);
        if (native)
            Assert.Equal(Path.GetFullPath(session.Daemon.Install), session.Daemon.ExePath());
        else
            Assert.NotEqual(Path.GetFullPath(session.Daemon.Install), session.Daemon.ExePath());
        return session;
    }

    private static bool Contains(NativeHome home, string text) =>
        Directory.GetFiles(home.Paths.StateDir, "dg.db*").Any(file => File.ReadAllBytes(file).AsSpan().IndexOf(Encoding.UTF8.GetBytes(text)) >= 0);

    [Fact]
    public async Task Frames_SetGetListDeleteOnALiveHome_AnswerAndKeepTheValueOutOfFilesAndLogWithNoCredentialsDb()
    {
        Linux();
        var age = RealAge.Require();
        using var home = new NativeHome();
        MakeLive(home, age);
        await using var daemon = await StartAsync(home);

        var set = await daemon.SetAsync("consumer/example", Value, """{"provider":"example"}""");
        var get = await daemon.CallAsync("get", new JsonObject { ["name"] = "Consumer/Example" });
        var list = await daemon.CallAsync("list");
        var granted = await daemon.GrantTokenAsync("svc");
        var deleted = await daemon.CallAsync("delete", new JsonObject { ["name"] = "consumer/example" });

        Assert.True(set.GetProperty("ok").GetBoolean());
        Assert.Equal(Value, get.GetProperty("value").GetProperty("value").GetString());
        Assert.Equal("example", get.GetProperty("value").GetProperty("meta").GetProperty("provider").GetString());
        Assert.DoesNotContain(Value, list.GetRawText(), StringComparison.Ordinal);
        Assert.NotEmpty(granted);
        Assert.True(deleted.GetProperty("value").GetBoolean());
        Assert.DoesNotContain(Value, daemon.ReadLog(), StringComparison.Ordinal);
        Assert.False(Contains(home, Value));
        Assert.False(File.Exists(home.Paths.CredentialsDbPath));
    }

    [Fact]
    public async Task Frames_ValueSetOnALiveHome_SurvivesARestartThroughAFreshUnwrap()
    {
        Linux();
        var age = RealAge.Require();
        using var home = new NativeHome();
        MakeLive(home, age);
        await using (var first = await StartAsync(home))
        {
            await first.SetAsync("consumer/example", Value);
            await first.DisposeAsync();
            await first.Daemon.StopAsync();
        }

        await using var second = await StartAsync(home);
        var get = await second.CallAsync("get", new JsonObject { ["name"] = "consumer/example" });

        Assert.Equal(Value, get.GetProperty("value").GetProperty("value").GetString());
        Assert.False(File.Exists(home.Paths.CredentialsDbPath));
    }

    [Fact]
    public async Task GrantCredentialStore_PhoneFriendGrantOnALiveHome_ReadsTheStoredNumberKey()
    {
        Linux();
        var age = RealAge.Require();
        using var home = new NativeHome();
        MakeLive(home, age);
        await using var daemon = await StartAsync(home);
        Assert.True((await daemon.SetAsync("phone-friend/default/nostr-key", "nsec1fixture-live-number-key")).GetProperty("ok").GetBoolean());
        await daemon.GrantTokenAsync("phone-friend");

        var read = await new GrantCredentialStore(home.Paths).GetAsync("Phone-Friend/Default/Nostr-Key", TestContext.Current.CancellationToken);
        var names = await new GrantCredentialStore(home.Paths).ListNamesAsync(TestContext.Current.CancellationToken);

        Assert.Equal("nsec1fixture-live-number-key", read);
        Assert.Equal(["phone-friend/default/nostr-key"], names);
    }

    [Fact]
    public async Task Serve_LiveHomeWithTheNativeDaemonOff_ReadsWhatTheNativeDaemonWroteAndTheBunDaemonWritesNativeReads()
    {
        Linux();
        var age = RealAge.Require();
        using var home = new NativeHome();
        MakeLive(home, age);
        await using (var native = await StartAsync(home))
        {
            await native.SetAsync("consumer/example", Value);
            await native.DisposeAsync();
            await native.Daemon.StopAsync();
        }
        await using (var bun = await StartAsync(home, native: false))
        {
            var read = await bun.CallAsync("get", new JsonObject { ["name"] = "consumer/example" });
            Assert.Equal(Value, read.GetProperty("value").GetProperty("value").GetString());
            await bun.SetAsync("from/bun", Value + "-bun");
            await bun.DisposeAsync();
            await bun.Daemon.StopAsync();
        }

        await using var again = await StartAsync(home);
        var back = await again.CallAsync("get", new JsonObject { ["name"] = "from/bun" });

        Assert.Equal(Value + "-bun", back.GetProperty("value").GetProperty("value").GetString());
        Assert.False(File.Exists(home.Paths.CredentialsDbPath));
    }

    public static TheoryData<string> Causes => new("missing-identity", "loose-identity");

    [Theory]
    [MemberData(nameof(Causes))]
    public async Task Serve_LiveHomeWithADataKeyFailure_PrintsTheSameLineAsTheBunDaemonAndBindsNothing(string cause)
    {
        Linux();
        var age = RealAge.Require();
        using var home = new NativeHome();
        var identity = MakeLive(home, age);
        Settle(home);
        var failing = Path.Combine(home.Root, "failing.key");
        switch (cause)
        {
            case "missing-identity":
                home.Extra["DG_AGE_IDENTITY"] = failing;
                break;
            default:
                File.Copy(identity, failing);
                File.SetUnixFileMode(failing, (UnixFileMode)0b110_100_100);
                home.Extra["DG_AGE_IDENTITY"] = failing;
                break;
        }

        var native = await ServeAsync(home, native: true);
        Assert.Empty(home.ShimCalls);
        var bun = await ServeAsync(home, native: false);

        Assert.Equal(1, native.Exit);
        Assert.Equal(1, bun.Exit);
        Assert.Equal(DataKeyOf(bun), DataKeyOf(native));
        Assert.False(File.Exists(home.Paths.PidPath));
    }

    [Fact]
    public async Task Serve_LiveHomeWithAWrongIdentity_PrintsTheNoMatchLineBindsNothingAndLeavesTheBreakerClosed()
    {
        Linux();
        var age = RealAge.Require();
        using var home = new NativeHome();
        MakeLive(home, age);
        Settle(home);
        var failing = Path.Combine(home.Root, "wrong.key");
        var made = RealAge.Run(Path.Combine(age, "age-keygen"), ["-pq"], new Dictionary<string, string?>());
        File.WriteAllText(failing, made.Stdout.Split('\n').Single(line => line.StartsWith("AGE-SECRET-KEY-", StringComparison.Ordinal)) + "\n");
        File.SetUnixFileMode(failing, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        home.Extra["DG_AGE_IDENTITY"] = failing;
        home.Extra["DG_AGE_DIR"] = null;

        var run = await ServeAsync(home, native: true);

        Assert.Equal(1, run.Exit);
        Assert.Equal(DataKeyLine + AgeText("noMatch"), DataKeyOf(run));
        Assert.Empty(home.ShimCalls);
        Assert.False(File.Exists(home.Paths.PidPath));
        var breaker = Path.Combine(home.Paths.DaemonDir, "native-starts.json");
        if (File.Exists(breaker))
        {
            using var json = JsonDocument.Parse(File.ReadAllText(breaker));
            Assert.Empty(json.RootElement.GetProperty("starts").EnumerateArray());
            Assert.False(json.RootElement.GetProperty("open").GetBoolean());
        }
    }

    [Fact]
    public async Task Serve_LiveHomeMadeWithRealAge_ReadsTheCredentialsWithNoAgeOnPathAndNoAgeDir()
    {
        Linux();
        var age = RealAge.Require();
        using var home = new NativeHome();
        MakeLive(home, age);
        Settle(home);
        var noPrograms = Directory.CreateDirectory(Path.Combine(home.Root, "no-programs")).FullName;
        home.Extra["DG_AGE_DIR"] = null;
        home.Extra["PATH"] = noPrograms;
        await using var daemon = await StartAsync(home);

        var set = await daemon.SetAsync("consumer/example", Value);
        var get = await daemon.CallAsync("get", new JsonObject { ["name"] = "consumer/example" });

        Assert.True(set.GetProperty("ok").GetBoolean());
        Assert.Equal(Value, get.GetProperty("value").GetProperty("value").GetString());
    }

    [Fact]
    public async Task Serve_ThreeNativeStartsWithAnUnreachableIdentity_EachExit1WithTheDataKeyLineAndTheBreakerStaysClosed()
    {
        Linux();
        var age = RealAge.Require();
        using var home = new NativeHome();
        MakeLive(home, age);
        Settle(home);
        home.Extra["DG_AGE_IDENTITY"] = Path.Combine(home.Root, "missing.key");

        for (var attempt = 0; attempt < 4; attempt++)
        {
            var run = await ServeAsync(home, native: true);

            Assert.Equal(1, run.Exit);
            Assert.DoesNotContain("failed to start 3 times", run.Stderr, StringComparison.Ordinal);
            Assert.StartsWith(DataKeyLine + "age identity ", DataKeyOf(run), StringComparison.Ordinal);
            Assert.Empty(home.ShimCalls);
        }

        var breaker = Path.Combine(home.Paths.DaemonDir, "native-starts.json");
        if (File.Exists(breaker))
        {
            using var json = JsonDocument.Parse(File.ReadAllText(breaker));
            Assert.Empty(json.RootElement.GetProperty("starts").EnumerateArray());
            Assert.False(json.RootElement.GetProperty("open").GetBoolean());
        }
    }

    [Fact]
    public async Task Serve_UnstampedLiveHomeWithAnUnreachableIdentity_FailsInThePrestartWithTheSameLineAndNeverRecordsAStart()
    {
        Linux();
        var age = RealAge.Require();
        using var home = new NativeHome();
        MakeLive(home, age);
        home.Extra["DG_AGE_IDENTITY"] = Path.Combine(home.Root, "missing.key");

        for (var attempt = 0; attempt < 4; attempt++)
        {
            var run = await ServeAsync(home, native: true);

            Assert.Equal(1, run.Exit);
            Assert.StartsWith(DataKeyLine + "age identity ", DataKeyOf(run), StringComparison.Ordinal);
        }

        Assert.All(home.ShimCalls, call => Assert.Equal("daemon __prestart", call));
        Assert.False(File.Exists(Path.Combine(home.Paths.DaemonDir, "native-starts.json")));
        Assert.False(File.Exists(home.Paths.PidPath));
    }

    [Fact]
    public async Task Serve_HomeWithADgDbThatIsNotLive_KeepsUsingCredentialsDbAndNeverRunsAge()
    {
        Linux();
        var age = RealAge.Require();
        using var home = new NativeHome();
        MakeLive(home, age);
        using (var raw = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={home.Paths.DgDbPath};Pooling=False"))
        {
            raw.Open();
            using var command = raw.CreateCommand();
            command.CommandText = "DELETE FROM core_meta WHERE key = 'cred_live'";
            command.ExecuteNonQuery();
        }
        home.Extra["DG_AGE_DIR"] = Path.Combine(home.Root, "no-age-needed");
        home.Extra["DG_AGE_IDENTITY"] = Path.Combine(home.Root, "no-identity-needed.key");
        await using var daemon = await StartAsync(home);

        var set = await daemon.SetAsync("consumer/example", Value);

        Assert.True(set.GetProperty("ok").GetBoolean());
        Assert.True(File.Exists(home.Paths.CredentialsDbPath));
        Assert.False(Contains(home, Value));
    }
}

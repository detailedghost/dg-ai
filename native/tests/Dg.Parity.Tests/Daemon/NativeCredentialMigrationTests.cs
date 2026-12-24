using System.Net.WebSockets;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json.Nodes;
using Dg.Parity.Tests.Harness;
using Microsoft.Data.Sqlite;

namespace Dg.Parity.Tests.Daemon;

/// <summary>The credential move of <c>DG_DB_MIGRATE=1</c> on the native binary: the Bun one-shot moves, C# only reads the gate and the live flag.</summary>
[SupportedOSPlatform("linux")]
[SupportedOSPlatform("macos")]
public sealed class NativeCredentialMigrationTests
{
    private const string First = "legacy-fixture-credential-value";
    private const string Second = "legacy-fixture-second-value";
    private const string GrantToken = "legacy-fixture-grant-token";
    private const string Prestart = "daemon __prestart";
    private const string RecoveryLine = "dg daemon: dg.db has one age recipient; add a recovery recipient to ";
    private const int Fence = 1001;

    private static void Linux() => Assert.SkipUnless(OperatingSystem.IsLinux(), "the harness needs /proc and a POSIX shell");

    private static async Task<NativeHome> LegacyAsync(bool gate = true)
    {
        var home = new NativeHome();
        await home.BuildAsync("credentials-grants");
        if (gate)
            home.Extra["DG_DB_MIGRATE"] = "1";
        return home;
    }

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

    private static async Task StopAsync(NativeDaemonSession session)
    {
        await session.DisposeAsync();
        await session.Daemon.StopAsync();
    }

    private static async Task AssertAnswersAsAsync(NativeDaemonSession session)
    {
        var first = await session.CallAsync("get", new JsonObject { ["name"] = "legacy-api" });
        var second = await session.CallAsync("get", new JsonObject { ["name"] = "svc/provider/token" });
        var list = await session.CallAsync("list");

        Assert.Equal(First, first.GetProperty("value").GetProperty("value").GetString());
        Assert.Equal(Second, second.GetProperty("value").GetProperty("value").GetString());
        Assert.Equal("second", second.GetProperty("value").GetProperty("meta").GetProperty("note").GetString());
        Assert.Equal(["a", "b"], second.GetProperty("value").GetProperty("meta").GetProperty("tags").EnumerateArray().Select(tag => tag.GetString()).ToArray());
        var names = list.GetRawText();
        Assert.Contains("legacy-api", names, StringComparison.Ordinal);
        Assert.Contains("svc/provider/token", names, StringComparison.Ordinal);
        Assert.DoesNotContain(First, names, StringComparison.Ordinal);
    }

    private static async Task AssertGrantWorksAsync(NativeDaemonSession session)
    {
        using var socket = await session.OpenGrantSocketAsync("svc", GrantToken);
        Assert.Equal(WebSocketState.Open, socket.State);
        await Assert.ThrowsAnyAsync<WebSocketException>(async () => (await session.OpenGrantSocketAsync("svc", GrantToken + "-wrong")).Dispose());
    }

    private static object? Scalar(string file, string sql)
    {
        using var connection = new SqliteConnection($"Data Source={file};Mode=ReadOnly;Pooling=False");
        connection.Open();
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        return command.ExecuteScalar();
    }

    private static long UserVersion(string file) => (long)Scalar(file, "PRAGMA user_version")!;

    private static void Run(string file, string sql)
    {
        using var connection = new SqliteConnection($"Data Source={file};Pooling=False");
        connection.Open();
        foreach (var statement in sql.Split(';', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries))
        {
            using var command = connection.CreateCommand();
            command.CommandText = statement;
            command.ExecuteNonQuery();
        }
    }

    private static bool IsLive(NativeHome home) =>
        File.Exists(home.Paths.DgDbPath) && Scalar(home.Paths.DgDbPath, "SELECT typeof(value) || ':' || value FROM core_meta WHERE key = 'cred_live'") is "integer:1";

    private static string RunbookSql(string target)
    {
        var text = File.ReadAllText(Path.Combine(FrontDoorHost.Shared.RepoRoot, "docs", "runbooks", "dg-db.md"));
        var open = "```sql " + target + "\n";
        var start = text.IndexOf(open, StringComparison.Ordinal);
        Assert.True(start >= 0, $"the runbook has no sql block for {target}");
        var from = start + open.Length;
        return text[from..text.IndexOf("```", from, StringComparison.Ordinal)];
    }

    private static int PrestartCalls(NativeHome home) => home.ShimCalls.Count(call => call == Prestart);

    private static string[] FilesHolding(NativeHome home, params string[] texts) =>
        [.. Directory.GetFiles(home.Root, "*", SearchOption.AllDirectories).Where(file => !file.StartsWith(Path.Combine(home.UserHome, ".cache") + Path.DirectorySeparatorChar, StringComparison.Ordinal)).Where(file =>
        {
            var bytes = File.ReadAllBytes(file);
            return texts.Any(text => bytes.AsSpan().IndexOf(Encoding.UTF8.GetBytes(text)) >= 0);
        }).Select(file => Path.GetRelativePath(home.Root, file))];

    [Fact]
    public async Task Serve_GateOnAndALegacyCredentialsHome_MovesEverythingFencesTheOldFileAndAnswersAsBefore()
    {
        Linux();
        using var home = await LegacyAsync();
        Assert.Equal(1, UserVersion(home.Paths.CredentialsDbPath));
        Assert.False(File.Exists(home.Paths.DgDbPath));

        await using (var native = await StartAsync(home))
        {
            await AssertAnswersAsAsync(native);
            await AssertGrantWorksAsync(native);
            Assert.Single(native.Daemon.Stderr.Split('\n'), line => line.StartsWith(RecoveryLine, StringComparison.Ordinal));
            await StopAsync(native);
        }

        Assert.Equal([Prestart], home.ShimCalls);
        Assert.True(IsLive(home));
        Assert.Equal(Fence, UserVersion(home.Paths.CredentialsDbPath));
        Assert.Equal(2L, Scalar(home.Paths.DgDbPath, "SELECT count(*) FROM cred_credentials"));
        Assert.Equal(1L, Scalar(home.Paths.DgDbPath, "SELECT count(*) FROM cred_grants"));
        Assert.Equal("svc", Scalar(home.Paths.DgDbPath, "SELECT prefix FROM cred_grants"));
        Assert.False(File.Exists(Path.Combine(home.Paths.StateDir, "identity.in-keychain")));
        Assert.True(File.Exists(Path.Combine(home.Paths.StateDir, "identity.agekey")));
        Assert.Empty(Directory.GetFiles(home.KeychainDir));
        Assert.NotEmpty(Directory.GetFiles(Path.Combine(home.Paths.StateDir, "backup"), "credentials-*.db.age"));
        Assert.Empty(FilesHolding(home, First, Second, GrantToken));
    }

    [Fact]
    public async Task Serve_MovedHomeWithTheGateOffOrOn_StaysLiveReadsDgDbAndNeverTouchesTheFencedFileOrRunsTheOneShotAgain()
    {
        Linux();
        using var home = await LegacyAsync();
        await using (var moving = await StartAsync(home))
            await StopAsync(moving);
        var fenced = System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(home.Paths.CredentialsDbPath));

        home.Extra.Remove("DG_DB_MIGRATE");
        await using (var off = await StartAsync(home))
        {
            await AssertAnswersAsAsync(off);
            await AssertGrantWorksAsync(off);
            Assert.True((await off.SetAsync("after/gate-off", "after-gate-off-value")).GetProperty("ok").GetBoolean());
            await StopAsync(off);
        }
        home.Extra["DG_DB_MIGRATE"] = "1";
        await using (var on = await StartAsync(home))
        {
            var get = await on.CallAsync("get", new JsonObject { ["name"] = "after/gate-off" });
            Assert.Equal("after-gate-off-value", get.GetProperty("value").GetProperty("value").GetString());
            await StopAsync(on);
        }

        Assert.Equal(1, PrestartCalls(home));
        Assert.Equal(3L, Scalar(home.Paths.DgDbPath, "SELECT count(*) FROM cred_credentials"));
        Assert.Equal(fenced, System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(home.Paths.CredentialsDbPath)));
        Assert.Equal(Fence, UserVersion(home.Paths.CredentialsDbPath));
    }

    [Fact]
    public async Task Serve_MovedHomeWhoseOldFileLostItsFence_RunsTheOneShotAgainAndFencesItWithoutCopyingAgain()
    {
        Linux();
        using var home = await LegacyAsync();
        await using (var moving = await StartAsync(home))
            await StopAsync(moving);
        Run(home.Paths.CredentialsDbPath, "PRAGMA user_version = 1");
        var live = Scalar(home.Paths.DgDbPath, "SELECT value FROM core_meta WHERE key = 'cred_migrated_at'");

        await using (var again = await StartAsync(home))
        {
            await AssertAnswersAsAsync(again);
            await StopAsync(again);
        }

        Assert.Equal(2, PrestartCalls(home));
        Assert.Equal(Fence, UserVersion(home.Paths.CredentialsDbPath));
        Assert.Equal(live, Scalar(home.Paths.DgDbPath, "SELECT value FROM core_meta WHERE key = 'cred_migrated_at'"));
        Assert.Equal(2L, Scalar(home.Paths.DgDbPath, "SELECT count(*) FROM cred_credentials"));
    }

    [Fact]
    public async Task Serve_GateOnAndAFreshHome_StartsLiveBehindAFencedStubAndSetWorksInBothRuntimes()
    {
        Linux();
        using var home = new NativeHome();
        home.Extra["DG_DB_MIGRATE"] = "1";

        await using (var native = await StartAsync(home))
        {
            Assert.True((await native.SetAsync("fresh/native", "fresh-native-value")).GetProperty("ok").GetBoolean());
            await StopAsync(native);
        }
        Assert.True(IsLive(home));
        Assert.Equal(Fence, UserVersion(home.Paths.CredentialsDbPath));
        await using (var bun = await StartAsync(home, native: false))
        {
            var read = await bun.CallAsync("get", new JsonObject { ["name"] = "fresh/native" });
            Assert.Equal("fresh-native-value", read.GetProperty("value").GetProperty("value").GetString());
            Assert.True((await bun.SetAsync("fresh/bun", "fresh-bun-value")).GetProperty("ok").GetBoolean());
            await StopAsync(bun);
        }
        await using (var again = await StartAsync(home))
        {
            var back = await again.CallAsync("get", new JsonObject { ["name"] = "fresh/bun" });
            Assert.Equal("fresh-bun-value", back.GetProperty("value").GetProperty("value").GetString());
            await StopAsync(again);
        }

        Assert.Equal(2L, Scalar(home.Paths.DgDbPath, "SELECT count(*) FROM cred_credentials"));
        Assert.Equal(Fence, UserVersion(home.Paths.CredentialsDbPath));
    }

    [Fact]
    public async Task Serve_NoGateSettingAndAFreshHome_StartsLiveBehindAFencedStub()
    {
        Linux();
        using var home = new NativeHome { GateUnpinned = true };

        await using (var native = await StartAsync(home))
        {
            Assert.True((await native.SetAsync("fresh/default", "fresh-default-value")).GetProperty("ok").GetBoolean());
            await StopAsync(native);
        }

        Assert.True(IsLive(home));
        Assert.Equal(Fence, UserVersion(home.Paths.CredentialsDbPath));
    }

    [Fact]
    public async Task Serve_NoGateSettingAndALegacyHome_MovesEverythingAndFencesTheOldFile()
    {
        Linux();
        using var home = await LegacyAsync(gate: false);
        home.GateUnpinned = true;

        await using (var native = await StartAsync(home))
        {
            await AssertAnswersAsAsync(native);
            await StopAsync(native);
        }

        Assert.True(IsLive(home));
        Assert.Equal(Fence, UserVersion(home.Paths.CredentialsDbPath));
        Assert.Equal(2L, Scalar(home.Paths.DgDbPath, "SELECT count(*) FROM cred_credentials"));
        Assert.Equal([Prestart], home.ShimCalls);
    }

    [Fact]
    public async Task Serve_ConfigSaysMigrateFalseOnALegacyHome_NeverMovesAndPrintsNoMigrationLine()
    {
        Linux();
        using var home = await LegacyAsync(gate: false);
        home.GateUnpinned = true;
        Directory.CreateDirectory(Path.GetDirectoryName(home.Paths.ConfigTomlPath)!);
        File.WriteAllText(home.Paths.ConfigTomlPath, "[db]\nmigrate = false\n");

        string stderr;
        await using (var native = await StartAsync(home))
        {
            await AssertAnswersAsAsync(native);
            stderr = native.Daemon.Stderr;
            await StopAsync(native);
        }

        Assert.False(File.Exists(home.Paths.DgDbPath));
        Assert.DoesNotContain("dg.db", stderr, StringComparison.Ordinal);
        Assert.Equal(1, UserVersion(home.Paths.CredentialsDbPath));
    }

    [Fact]
    public async Task Serve_NoGateSettingAndTheBunDaemon_ServesFromCredentialsDbAndPrintsNoLine()
    {
        Linux();
        using var home = await LegacyAsync(gate: false);
        home.GateUnpinned = true;

        string stderr;
        await using (var bun = await StartAsync(home, native: false))
        {
            await AssertAnswersAsAsync(bun);
            stderr = bun.Daemon.Stderr;
            await StopAsync(bun);
        }

        Assert.False(File.Exists(home.Paths.DgDbPath));
        Assert.DoesNotContain("dg.db", stderr, StringComparison.Ordinal);
        Assert.Equal(1, UserVersion(home.Paths.CredentialsDbPath));
    }

    [Fact]
    public async Task Serve_GateOff_ChangesNothingOnALegacyHome()
    {
        Linux();
        using var home = await LegacyAsync(gate: false);

        string stderr;
        await using (var native = await StartAsync(home))
        {
            await AssertAnswersAsAsync(native);
            stderr = native.Daemon.Stderr;
            await StopAsync(native);
        }

        Assert.DoesNotContain("dg.db", stderr, StringComparison.Ordinal);
        Assert.False(File.Exists(home.Paths.DgDbPath));
        Assert.False(File.Exists(Path.Combine(home.Paths.StateDir, "identity.in-keychain")));
        Assert.Empty(Directory.GetFiles(home.KeychainDir));
        Assert.False(Directory.Exists(Path.Combine(home.Paths.StateDir, "backup")));
        Assert.Equal(1, UserVersion(home.Paths.CredentialsDbPath));
    }

    [Fact]
    public async Task Serve_GateOnWithTheBunDaemon_NeverMovesAndKeepsReadingCredentialsDb()
    {
        Linux();
        using var home = await LegacyAsync();

        await using (var bun = await StartAsync(home, native: false))
        {
            await AssertAnswersAsAsync(bun);
            await StopAsync(bun);
        }

        Assert.False(File.Exists(home.Paths.DgDbPath));
        Assert.Equal(1, UserVersion(home.Paths.CredentialsDbPath));
        Assert.Equal(0, PrestartCalls(home));
    }

    [Fact]
    public async Task Rollback_RunbookStepsOnAMovedHome_GiveTheCredentialsBackToBothRuntimesAndAGatedStartMovesThemAgain()
    {
        Linux();
        using var home = await LegacyAsync();
        await using (var moving = await StartAsync(home))
            await StopAsync(moving);
        Assert.True(IsLive(home));

        home.Extra.Remove("DG_DB_MIGRATE");
        Run(home.Paths.CredentialsDbPath, RunbookSql("credentials.db"));
        Run(home.Paths.DgDbPath, RunbookSql("dg.db"));
        Assert.False(IsLive(home));
        Assert.Equal(1, UserVersion(home.Paths.CredentialsDbPath));
        Assert.Equal(0L, Scalar(home.Paths.DgDbPath, "SELECT count(*) FROM cred_credentials"));

        await using (var native = await StartAsync(home))
        {
            await AssertAnswersAsAsync(native);
            Assert.True((await native.SetAsync("after/rollback", "after-rollback-value")).GetProperty("ok").GetBoolean());
            await StopAsync(native);
        }
        await using (var bun = await StartAsync(home, native: false))
        {
            await AssertAnswersAsAsync(bun);
            await StopAsync(bun);
        }
        Assert.False(IsLive(home));
        Assert.Equal(1, UserVersion(home.Paths.CredentialsDbPath));

        home.Extra["DG_DB_MIGRATE"] = "1";
        await using (var again = await StartAsync(home))
        {
            await AssertAnswersAsAsync(again);
            var get = await again.CallAsync("get", new JsonObject { ["name"] = "after/rollback" });
            Assert.Equal("after-rollback-value", get.GetProperty("value").GetProperty("value").GetString());
            await StopAsync(again);
        }
        Assert.True(IsLive(home));
        Assert.Equal(Fence, UserVersion(home.Paths.CredentialsDbPath));
        Assert.Equal(3L, Scalar(home.Paths.DgDbPath, "SELECT count(*) FROM cred_credentials"));
    }
}

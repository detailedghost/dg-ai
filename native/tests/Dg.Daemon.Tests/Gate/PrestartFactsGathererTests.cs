using System.Security.Cryptography;
using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Paths;
using Dg.Daemon.Gate;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.DgDb;

namespace Dg.Daemon.Tests.Gate;

public sealed class PrestartFactsGathererTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-facts-").FullName;
    private readonly Dictionary<string, string?> _env;

    public PrestartFactsGathererTests()
    {
        foreach (var sub in new[] { "home", "dg", "run" })
            Directory.CreateDirectory(Path.Combine(_root, sub));
        _env = new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["HOME"] = Path.Combine(_root, "home"),
            ["DG_HOME"] = Path.Combine(_root, "dg"),
            ["XDG_CONFIG_HOME"] = Path.Combine(_root, "home", ".config"),
            ["XDG_DATA_HOME"] = Path.Combine(_root, "home", ".local", "share"),
            ["XDG_STATE_HOME"] = Path.Combine(_root, "home", ".local", "state"),
            ["XDG_CACHE_HOME"] = Path.Combine(_root, "home", ".cache"),
            ["XDG_RUNTIME_DIR"] = Path.Combine(_root, "run"),
        };
        Paths = DgPaths.Resolve(new DgPathSeams(OperatingSystem.IsWindows() ? DgPlatform.Windows : DgPlatform.Linux, Path.Combine(_root, "home"), _root, _env)).GetOrThrow();
        Record = Path.Combine(_root, "active", "active-daemon.json");
    }

    public void Dispose()
    {
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
        Directory.Delete(_root, recursive: true);
    }

    private DgPaths Paths { get; }

    private string Record { get; }

    private sealed class FakeHttp(Func<int, LoopbackResponse> answer) : ILoopbackHttp
    {
        public List<int> Ports { get; } = [];

        public Task<LoopbackResponse> GetAsync(int port, string path, string hostHeader, TimeSpan timeout, CancellationToken cancellationToken)
        {
            Ports.Add(port);
            return Task.FromResult(answer(port));
        }
    }

    private GatherSeams Seams(ILoopbackHttp? http = null, Func<int, bool>? alive = null) =>
        new() { Env = _env, ActiveDaemonPath = Record, Http = http, PidAlive = alive };

    private void CreateDbAt(int userVersion)
    {
        Directory.CreateDirectory(Paths.DaemonDir);
        using var raw = RawDb.Create(Paths.DbPath);
        RawDb.Run(raw, "CREATE TABLE placeholder (id INTEGER PRIMARY KEY) STRICT");
        RawDb.Run(raw, $"PRAGMA user_version = {userVersion}");
    }

    private void PlantRecord(string stateDir, int pid = 4242, int port = 47001, string instanceId = "other-instance")
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Record)!);
        File.WriteAllText(
            Record,
            $$"""{"pid":{{pid}},"port":{{port}},"instanceId":"{{instanceId}}","version":"1.0.0","home":null,"stateDir":"{{System.Text.Json.JsonEncodedText.Encode(stateDir)}}"}"""
        );
    }

    private static LoopbackResponse Healthy(string instanceId) =>
        new(200, Encoding.UTF8.GetBytes($$"""{"daemon":"dg-daemon","instanceId":"{{instanceId}}"}"""));

    [Fact]
    public async Task Gather_EmptyHome_HasNoStampNoDatabaseNoConfigNoRecordAndNoLegacyPath()
    {
        var facts = await PrestartFactsGatherer.GatherAsync(Paths, Seams(), TestContext.Current.CancellationToken);

        Assert.Equal(PrestartStamp.Current, facts.Expected);
        Assert.Null(facts.Stamp);
        Assert.Null(facts.DbUserVersion);
        Assert.Null(facts.JobsVersion);
        Assert.Null(facts.ActiveDaemon);
        Assert.False(facts.LegacyLayout);
    }

    [Fact]
    public async Task Gather_MissingDatabaseFile_IsNotBelowTheSchema()
    {
        var facts = await PrestartFactsGatherer.GatherAsync(Paths, Seams(), TestContext.Current.CancellationToken);

        Assert.Equal(PrestartReason.None, PrestartCheck.Evaluate(facts).Reasons & PrestartReason.DbBelowCurrent);
    }

    private async Task<PrestartFacts> GatherWith(string? gate = null)
    {
        if (gate is not null)
            _env["DG_DB_MIGRATE"] = gate;
        return await PrestartFactsGatherer.GatherAsync(Paths, Seams(), TestContext.Current.CancellationToken);
    }

    private void WriteConfig(string text)
    {
        Directory.CreateDirectory(Paths.ConfigDir);
        File.WriteAllText(Paths.ConfigTomlPath, text);
    }

    [Fact]
    public async Task Gather_NoGate_IsOnAndReadsTheLiveFlagWithoutWriting()
    {
        DgDbFile.MakeLive(Paths.DgDbPath);
        var entries = Directory.GetFileSystemEntries(Paths.StateDir).Order().ToArray();
        var hash = SHA256.HashData(File.ReadAllBytes(Paths.DgDbPath));

        var facts = await GatherWith();

        Assert.True(facts.MigrateGate);
        Assert.True(facts.CredLive);
        Assert.Equal(entries, Directory.GetFileSystemEntries(Paths.StateDir).Order().ToArray());
        Assert.Equal(hash, SHA256.HashData(File.ReadAllBytes(Paths.DgDbPath)));
    }

    [Theory]
    [InlineData("1", true)]
    [InlineData("true", true)]
    [InlineData("YES", true)]
    [InlineData("on", true)]
    [InlineData("0", false)]
    [InlineData("false", false)]
    [InlineData("Off", false)]
    [InlineData("maybe", false)]
    [InlineData("", false)]
    public async Task Gather_EnvVar_SetsTheGateByTheSameWordsAsBun(string value, bool expected)
    {
        var facts = await GatherWith(value);

        Assert.Equal(expected, facts.MigrateGate);
    }

    [Theory]
    [InlineData("[daemon]\nnative = true\n", null, true)]
    [InlineData("[db]\nmigrate = true\n", null, true)]
    [InlineData("[db]\nmigrate = false\n", null, false)]
    [InlineData("[db]\nmigrate = true\n", "0", false)]
    [InlineData("[db]\nmigrate = false\n", "1", true)]
    [InlineData("[db]\nmigrate = \"yes\"\n", null, false)]
    [InlineData("not toml [", null, false)]
    [InlineData("not toml [", "1", true)]
    public async Task Gather_ConfigToml_SetsTheGateWhenNoEnvVarDecidesAndAnErrorIsOff(string toml, string? env, bool expected)
    {
        WriteConfig(toml);

        var facts = await GatherWith(env);

        Assert.Equal(expected, facts.MigrateGate);
    }

    [Fact]
    public async Task Gather_GateOnAndNoDgDb_IsNotLiveAndCreatesNothing()
    {
        var facts = await GatherWith("1");

        Assert.True(facts.MigrateGate);
        Assert.False(facts.CredLive);
        Assert.False(File.Exists(Paths.DgDbPath));
        Assert.False(Directory.Exists(Paths.StateDir));
    }

    [Theory]
    [InlineData("1", true)]
    [InlineData("'1'", false)]
    [InlineData("0", false)]
    [InlineData("1.0", false)]
    public async Task Gather_GateOnAndCredLiveStored_IsLiveOnlyForTheInteger1AndWritesNothing(string literal, bool expected)
    {
        DgDbFile.Create(Paths.DgDbPath);
        DgDbFile.SetMeta(Paths.DgDbPath, "cred_live", literal);
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
        var before = Directory.GetFileSystemEntries(Paths.StateDir).Order().ToArray();
        var hash = SHA256.HashData(File.ReadAllBytes(Paths.DgDbPath));

        var facts = await GatherWith("1");

        Assert.Equal(expected, facts.CredLive);
        Assert.Equal(before, Directory.GetFileSystemEntries(Paths.StateDir).Order().ToArray());
        Assert.Equal(hash, SHA256.HashData(File.ReadAllBytes(Paths.DgDbPath)));
    }

    private void CreateCredentialsDbAt(int userVersion)
    {
        Directory.CreateDirectory(Paths.DaemonDir);
        using var raw = RawDb.Create(Paths.CredentialsDbPath);
        RawDb.Run(raw, "CREATE TABLE placeholder (id INTEGER PRIMARY KEY) STRICT");
        RawDb.Run(raw, $"PRAGMA user_version = {userVersion}");
    }

    [Theory]
    [InlineData(0, true)]
    [InlineData(1, true)]
    [InlineData(1001, false)]
    [InlineData(1002, false)]
    public async Task Gather_GateOnAndLiveHome_ReportsAnOldFileBelowTheFenceAndTouchesNothing(int userVersion, bool unfenced)
    {
        DgDbFile.MakeLive(Paths.DgDbPath);
        CreateCredentialsDbAt(userVersion);
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
        var before = Directory.GetFileSystemEntries(Paths.DaemonDir).Order().ToArray();
        var hash = SHA256.HashData(File.ReadAllBytes(Paths.CredentialsDbPath));

        var facts = await GatherWith("1");

        Assert.Equal(unfenced, facts.CredentialsUnfenced);
        Assert.Equal(before, Directory.GetFileSystemEntries(Paths.DaemonDir).Order().ToArray());
        Assert.Equal(hash, SHA256.HashData(File.ReadAllBytes(Paths.CredentialsDbPath)));
    }

    [Fact]
    public async Task Gather_GateOnAndLiveHomeWithAnEmptyOldFile_ReportsItUnfencedBecauseTheFenceWriterMayHaveDiedBeforeThePragma()
    {
        DgDbFile.MakeLive(Paths.DgDbPath);
        Directory.CreateDirectory(Paths.DaemonDir);
        File.WriteAllBytes(Paths.CredentialsDbPath, []);

        Assert.True((await GatherWith("1")).CredentialsUnfenced);
        Assert.Empty(File.ReadAllBytes(Paths.CredentialsDbPath));
    }

    [Fact]
    public async Task Gather_GateOnAndLiveHomeWithAnOldFileThatIsNotADatabase_AsksForNoFenceBecauseNoBuildCanOpenIt()
    {
        DgDbFile.MakeLive(Paths.DgDbPath);
        Directory.CreateDirectory(Paths.DaemonDir);
        File.WriteAllText(Paths.CredentialsDbPath, "this is not a database file at all, but it is long enough to read as a header, and more");

        Assert.False((await GatherWith("1")).CredentialsUnfenced);
    }

    [Fact]
    public async Task Gather_GateOnAndLiveHomeWithNoOldFile_HasNothingToFence()
    {
        DgDbFile.MakeLive(Paths.DgDbPath);

        Assert.False((await GatherWith("1")).CredentialsUnfenced);
    }

    [Fact]
    public async Task Gather_GateOnAndNotLiveOrGateOff_DoesNotAskForAFence()
    {
        CreateCredentialsDbAt(1);
        Assert.False((await GatherWith("1")).CredentialsUnfenced);

        DgDbFile.MakeLive(Paths.DgDbPath);
        Assert.False((await GatherWith("0")).CredentialsUnfenced);
    }

    [Fact]
    public async Task Gather_GateOnAndDgDbThatIsNotADatabase_IsNotLive()
    {
        Directory.CreateDirectory(Paths.StateDir);
        File.WriteAllText(Paths.DgDbPath, "this is not a database file at all, but it is long enough to read as a header");

        var facts = await GatherWith("1");

        Assert.False(facts.CredLive);
    }

    [Theory]
    [InlineData(12)]
    [InlineData(15)]
    [InlineData(16)]
    [InlineData(17)]
    public async Task Gather_DatabaseAtAVersion_GivesThatUserVersionAndTouchesNothing(int userVersion)
    {
        CreateDbAt(userVersion);
        var hash = SHA256.HashData(File.ReadAllBytes(Paths.DbPath));
        var entries = Directory.GetFileSystemEntries(Paths.DaemonDir).Order().ToArray();

        var facts = await PrestartFactsGatherer.GatherAsync(Paths, Seams(), TestContext.Current.CancellationToken);

        Assert.Equal(userVersion, facts.DbUserVersion);
        Assert.Equal(hash, SHA256.HashData(File.ReadAllBytes(Paths.DbPath)));
        Assert.Equal(entries, Directory.GetFileSystemEntries(Paths.DaemonDir).Order().ToArray());
    }

    [Fact]
    public async Task Gather_VersionSixteenLivesOnlyInTheWalFile_GivesSixteen()
    {
        var stage = Path.Combine(_root, "stage");
        Directory.CreateDirectory(stage);
        var staged = Path.Combine(stage, "daemon.db");
        using (var raw = RawDb.Create(staged))
        {
            RawDb.Run(raw, "CREATE TABLE placeholder (id INTEGER PRIMARY KEY) STRICT");
            RawDb.Run(raw, "PRAGMA user_version = 15");
            RawDb.Run(raw, "PRAGMA journal_mode = WAL");
            RawDb.Run(raw, "PRAGMA wal_autocheckpoint = 0");
            RawDb.Run(raw, "PRAGMA user_version = 16");
            Directory.CreateDirectory(Paths.DaemonDir);
            File.Copy(staged, Paths.DbPath);
            File.Copy(staged + "-wal", Paths.DbPath + "-wal");
        }
        Assert.Equal(15, System.Buffers.Binary.BinaryPrimitives.ReadInt32BigEndian(File.ReadAllBytes(Paths.DbPath).AsSpan(60, 4)));

        var facts = await PrestartFactsGatherer.GatherAsync(Paths, Seams(), TestContext.Current.CancellationToken);

        Assert.Equal(16, facts.DbUserVersion);
    }

    [Fact]
    public async Task Gather_StampFile_IsReadFromTheDaemonDirectory()
    {
        TestStamp.Write(Paths, "9.9.9", 15);

        var facts = await PrestartFactsGatherer.GatherAsync(Paths, Seams(), TestContext.Current.CancellationToken);

        Assert.Equal(new PrestartStamp("9.9.9", 15), facts.Stamp);
    }

    [Theory]
    [InlineData("""{"jobsVersion":2}""", 2.0)]
    [InlineData("""{"jobsVersion":1}""", 1.0)]
    [InlineData("""{"jobsVersion":"2"}""", null)]
    [InlineData("""{"jobs":{}}""", null)]
    [InlineData("{not json", null)]
    [InlineData("[]", null)]
    public async Task Gather_ConfigJson_GivesTheJobsVersionOrNone(string body, double? expected)
    {
        Directory.CreateDirectory(Paths.DaemonDir);
        File.WriteAllText(Paths.DaemonConfigPath, body);

        var facts = await PrestartFactsGatherer.GatherAsync(Paths, Seams(), TestContext.Current.CancellationToken);

        Assert.Equal(expected, facts.JobsVersion);
        Assert.Equal(body, File.ReadAllText(Paths.DaemonConfigPath));
    }

    [Fact]
    public async Task Gather_LegacySourcePath_SetsLegacyLayout()
    {
        Directory.CreateDirectory(Path.Combine(Paths.LegacyHome, "skills"));

        var facts = await PrestartFactsGatherer.GatherAsync(Paths, Seams(), TestContext.Current.CancellationToken);

        Assert.True(facts.LegacyLayout);
    }

    [Fact]
    public async Task Gather_RecordOfAliveDaemonThatAnswersWithItsInstance_IsLiveAndOfAnotherStateDirectory()
    {
        PlantRecord(Path.Combine(_root, "other-state"), port: 47123);
        var http = new FakeHttp(_ => Healthy("other-instance"));

        var facts = await PrestartFactsGatherer.GatherAsync(Paths, Seams(http, alive: _ => true), TestContext.Current.CancellationToken);

        var fact = Assert.IsType<ActiveDaemonFact>(facts.ActiveDaemon);
        Assert.True(fact.Live);
        Assert.False(fact.SameStateDir);
        Assert.Equal([47123], http.Ports);
        Assert.Equal(4242, fact.Record.Pid);
    }

    [Fact]
    public async Task Gather_RecordOfDeadPid_IsNotLiveAndMakesNoHealthCall()
    {
        PlantRecord(Path.Combine(_root, "other-state"));
        var http = new FakeHttp(_ => Healthy("other-instance"));

        var facts = await PrestartFactsGatherer.GatherAsync(Paths, Seams(http, alive: _ => false), TestContext.Current.CancellationToken);

        Assert.False(facts.ActiveDaemon!.Live);
        Assert.Empty(http.Ports);
    }

    [Fact]
    public async Task Gather_HealthAnswerOfAnotherInstance_IsNotLive()
    {
        PlantRecord(Path.Combine(_root, "other-state"));
        var http = new FakeHttp(_ => Healthy("a-different-instance"));

        var facts = await PrestartFactsGatherer.GatherAsync(Paths, Seams(http, alive: _ => true), TestContext.Current.CancellationToken);

        Assert.False(facts.ActiveDaemon!.Live);
    }

    [Fact]
    public async Task Gather_RecordStateDirectoryThatIsALinkToTheOwn_IsTheSameStateDirectory()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symlink creation needs a privilege");
        Directory.CreateDirectory(Paths.StateDir);
        var link = Path.Combine(_root, "state-link");
        Directory.CreateSymbolicLink(link, Paths.StateDir);
        PlantRecord(link);

        var facts = await PrestartFactsGatherer.GatherAsync(
            Paths,
            Seams(new FakeHttp(_ => Healthy("other-instance")), alive: _ => true),
            TestContext.Current.CancellationToken
        );

        Assert.True(facts.ActiveDaemon!.SameStateDir);
    }

    [Theory]
    [InlineData("{not json")]
    [InlineData("""{"pid":1,"port":2}""")]
    [InlineData("""{"pid":1,"port":2,"instanceId":"x","version":"1","home":7,"stateDir":"/s"}""")]
    public async Task Gather_UnreadableRecord_IsNoRecord(string body)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Record)!);
        File.WriteAllText(Record, body);

        var facts = await PrestartFactsGatherer.GatherAsync(Paths, Seams(), TestContext.Current.CancellationToken);

        Assert.Null(facts.ActiveDaemon);
    }

    [Fact]
    public void ActiveDaemonPath_IgnoresDgHomeAndThePathFence()
    {
        var env = new Dictionary<string, string?> { ["DG_HOME"] = "/x/dg-home", ["DG_PATH_FENCE"] = "/x", ["XDG_STATE_HOME"] = "/x/state" };
        var seams = new DgPathSeams(DgPlatform.Linux, "/x/home", "/x/cwd", env);

        var path = ActiveDaemonFile.PathFor(seams);

        Assert.Equal(Path.Combine("/x/state/dg/daemon", "active-daemon.json"), path);
    }

    [Fact]
    public void ActiveDaemonPath_NoStateRootInTheEnv_FallsBackToTheHomeStateDirectory()
    {
        var seams = new DgPathSeams(DgPlatform.Linux, "/x/home", "/x/cwd", new Dictionary<string, string?> { ["DG_HOME"] = "/x/dg-home" });

        Assert.Equal(Path.Combine("/x/home/.local/state/dg/daemon", "active-daemon.json"), ActiveDaemonFile.PathFor(seams));
    }

    [Fact]
    public void Read_RecordWrittenByBun_GivesEveryField()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Record)!);
        File.WriteAllText(Record, """{"pid":11,"port":47002,"instanceId":"mine","version":"9.9.9","home":"/h","stateDir":"/s"}""");

        var record = ActiveDaemonFile.Read(Record);

        Assert.Equal(new ActiveDaemonRecord(11, 47002, "mine", "/h", "/s", "9.9.9"), record);
    }

    [Fact]
    public void Read_RecordWithNullHome_HasNullHome()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Record)!);
        File.WriteAllText(Record, """{"pid":11,"port":47002,"instanceId":"mine","version":"9.9.9","home":null,"stateDir":"/s"}""");

        Assert.Null(ActiveDaemonFile.Read(Record)!.Home);
    }

    [Fact]
    public void StateRealPath_ComparisonOnWindows_FoldsCase()
    {
        Assert.True(ActiveDaemonFile.SameStateDir("C:\\Users\\A\\state", "c:\\users\\a\\STATE", windows: true));
        Assert.False(ActiveDaemonFile.SameStateDir("/x/State", "/x/state", windows: false));
    }
}

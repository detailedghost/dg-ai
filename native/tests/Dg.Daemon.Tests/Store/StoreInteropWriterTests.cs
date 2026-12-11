using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Store;

public sealed class StoreInteropWriterTests
{
    public const string DirectoryVariable = "DG_DAEMON_INTEROP_DIR";

    public static TheoryData<string> ScenarioNames => new(StoreScenario.Names);

    [Theory]
    [MemberData(nameof(ScenarioNames))]
    public void Write_BunScenario_LeavesAHomeThatBunReadsAndTheRowsStillMatch(string name)
    {
        var scenario = StoreScenario.Load(name);
        var target = Environment.GetEnvironmentVariable(DirectoryVariable);
        var scratch = target is null ? Directory.CreateTempSubdirectory("dg-interop-").FullName : null;
        var home = Path.Combine(target ?? scratch!, name);
        Directory.CreateDirectory(home);
        try
        {
            var seeded = scenario.Seed();
            using (var rig = scenario.OpenRig(seeded))
                scenario.Replay(rig);
            Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
            File.Copy(seeded.DbPath, Path.Combine(home, "daemon.db"), overwrite: true);
            File.Copy(seeded.Paths.KeyPath, Path.Combine(home, "key"), overwrite: true);
            Assert.False(File.Exists(seeded.WalPath));
            var expected = scenario.ExpectedTables();
            var actual = scenario.ActualTables(seeded);
            foreach (var (table, rows) in expected)
                Assert.Equal(rows, actual[table]);
            seeded.Dispose();
        }
        finally
        {
            if (scratch is not null)
                Directory.Delete(scratch, recursive: true);
        }
    }
}

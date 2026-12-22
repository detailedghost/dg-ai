using Dg.Phone.Store.Schema;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Tests.Store.Schema;

public sealed class PhoneSchemaProbeTests : IDisposable
{
    private readonly SchemaRig _rig = new();

    public void Dispose() => _rig.Dispose();

    [Fact]
    public async Task Migrate_OtherOpensAndWritesRaceIt_NeverFailsOnTheProbe()
    {
        ((Migrated)PhoneSchema.Migrate(_rig.DbPath, _rig.Dir)).Connection.Dispose();
        var failures = new System.Collections.Concurrent.ConcurrentBag<string>();
        var until = Environment.TickCount64 + 5000;
        var workers = Enumerable
            .Range(0, 6)
            .Select(worker =>
                Task.Run(
                    () =>
                    {
                        for (var i = 0; Environment.TickCount64 < until; i++)
                        {
                            try
                            {
                                var opened = (Migrated)PhoneSchema.Migrate(_rig.DbPath, _rig.Dir);
                                SchemaRig.Exec(opened.Connection, $"INSERT OR REPLACE INTO settings (key, value) VALUES ('w{worker}-{i % 20}', '{new string('x', 3000)}')");
                                opened.Connection.Dispose();
                            }
                            catch (SqliteException e) when (e.SqliteErrorCode == 5 || e.SqliteErrorCode == 6)
                            { }
                            catch (SqliteException e)
                            {
                                failures.Add(e.Message);
                            }
                        }
                    },
                    TestContext.Current.CancellationToken
                )
            )
            .ToArray();
        await Task.WhenAll(workers);

        Assert.Empty(failures);
    }

    [Fact]
    public void Migrate_FileThatIsNotADatabase_FailsWithASqliteErrorAndLeavesTheBytes()
    {
        File.WriteAllText(_rig.DbPath, new string('z', 4096));
        var before = File.ReadAllBytes(_rig.DbPath);

        Assert.Throws<SqliteException>(() => PhoneSchema.Migrate(_rig.DbPath, _rig.Dir));

        Assert.Equal(before, File.ReadAllBytes(_rig.DbPath));
    }
}

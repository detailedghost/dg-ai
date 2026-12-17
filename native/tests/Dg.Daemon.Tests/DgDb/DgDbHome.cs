using Dg.Core.Paths;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.DgDb;

/// <summary>A temp dg home whose dg.db is made by <see cref="DgDbFile"/>.</summary>
internal sealed class DgDbHome : IDisposable
{
    public DgDbHome()
    {
        Root = Directory.CreateTempSubdirectory("dg-dgdb-home-").FullName;
        Env = new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["HOME"] = Path.Combine(Root, "user"),
            ["USERPROFILE"] = Path.Combine(Root, "user"),
            ["DG_HOME"] = Path.Combine(Root, "dg"),
            ["XDG_CONFIG_HOME"] = Path.Combine(Root, "user", ".config"),
            ["XDG_STATE_HOME"] = Path.Combine(Root, "user", ".local", "state"),
            ["PATH"] = $"/usr/bin{Path.PathSeparator}/bin",
        };
        Directory.CreateDirectory(Path.Combine(Root, "user"));
        Paths = DgDbFile.PathsFor(Env);
    }

    public string Root { get; }

    public Dictionary<string, string?> Env { get; }

    public DgPaths Paths { get; }

    public string DbPath => Paths.DgDbPath;

    public void Create(string journalMode = "WAL", bool cred = true, int credVersion = 1) =>
        DgDbFile.Create(DbPath, journalMode, cred, credVersion);

    public void Sql(string sql) => DgDbFile.Sql(DbPath, sql);

    public void SetMeta(string key, string literal) => DgDbFile.SetMeta(DbPath, key, literal);

    public void Close()
    {
        SqliteConnection.ClearAllPools();
        foreach (var suffix in new[] { "-wal", "-shm" })
        {
            if (File.Exists(DbPath + suffix))
                File.Delete(DbPath + suffix);
        }
    }

    public void Dispose()
    {
        SqliteConnection.ClearAllPools();
        Directory.Delete(Root, recursive: true);
    }
}

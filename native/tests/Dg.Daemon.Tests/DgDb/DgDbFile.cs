using Dg.Core.Json;
using Dg.Core.Paths;

namespace Dg.Daemon.Tests.DgDb;

/// <summary>Builds a dg.db the way TypeScript does: the core rows of core.json and the SQL file of the cred domain.</summary>
internal static class DgDbFile
{
    private static readonly JsValue Core = JsJson.Parse(
        File.ReadAllBytes(RepoPaths.Combine("pkg", "common", "fixtures", "dgdb", "core.json"))
    );

    public static string CredSql { get; } = File.ReadAllText(RepoPaths.Combine("pkg", "common", "data", "dg-db-cred-v1.sql"));

    public static void Create(string dbPath, string journalMode = "WAL", bool cred = true, int credVersion = 1)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(dbPath)!);
        using var raw = RawDb.Create(dbPath);
        RawDb.Run(raw, $"PRAGMA journal_mode = {journalMode}");
        foreach (var row in Core.List("master"))
            RawDb.Run(raw, row.Text("sql"));
        RawDb.Run(raw, "INSERT INTO schema_migrations (domain, version, updated_at) VALUES ('core', 1, 0)");
        if (!cred)
            return;
        RawDb.Run(raw, CredSql);
        RawDb.Run(raw, $"INSERT INTO schema_migrations (domain, version, updated_at) VALUES ('cred', {credVersion}, 0)");
    }

    public static void Sql(string dbPath, string sql)
    {
        using var raw = RawDb.Open(dbPath, readOnly: false);
        RawDb.Run(raw, sql);
    }

    public static void SetMeta(string dbPath, string key, string literal) =>
        Sql(dbPath, $"INSERT OR REPLACE INTO core_meta (key, value) VALUES ('{key}', {literal})");

    public static string TableNames(string dbPath)
    {
        using var raw = RawDb.Open(dbPath);
        return string.Join(",", RawDb.Tables(raw));
    }

    /// <summary>The cred domain, a stand-in wrapped key and cred_live = 1.</summary>
    public static void MakeLive(string dbPath)
    {
        Create(dbPath);
        SetMeta(dbPath, "dek_wrapped", "x'01'");
        SetMeta(dbPath, "cred_live", "1");
    }

    public static void MakeLive(string dbPath, byte[] wrapped)
    {
        MakeLive(dbPath);
        SetMeta(dbPath, "dek_wrapped", $"x'{Convert.ToHexString(wrapped)}'");
    }

    public static DgPaths PathsFor(IReadOnlyDictionary<string, string?> env) => DgPaths.Resolve(DgPathSeams.Current(env)).GetOrThrow();
}

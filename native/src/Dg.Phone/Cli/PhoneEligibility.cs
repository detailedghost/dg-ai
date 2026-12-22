using Dg.Core.Paths;
using Dg.Phone.Listener;
using Dg.Phone.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Cli;

public static class PhoneEligibility
{
    private const int MaxLineName = 32;
    private const string FriendDb = "phone-friend.db";

    public static bool GateOpen(IReadOnlyDictionary<string, string?> env) => PhoneGate.IsNative(env);

    public static PhoneHome? Check(IReadOnlyDictionary<string, string?> env) => Check(env, ReadFacts);

    internal readonly record struct DbFacts(long Version, bool NumberKeyInStore);

    internal static PhoneHome? Check(IReadOnlyDictionary<string, string?> env, Func<string, DbFacts?> probe)
    {
        ArgumentNullException.ThrowIfNull(env);
        ArgumentNullException.ThrowIfNull(probe);
        var resolved = DgPaths.Resolve(DgPathSeams.Current(env));
        if (!resolved.IsOk)
            return null;
        var paths = resolved.Value!;
        if (LegacyFolderPresent(paths.LegacyHome, "phone", paths.PhoneRoot) || LegacyFolderPresent(paths.LegacyHome, "phone-friend", paths.PhoneFriendRoot))
            return null;
        if (FriendLineWaits(paths.PhoneFriendRoot))
            return null;
        try
        {
            return probe(PhoneDb.PathIn(paths)) switch
            {
                null => new PhoneHome(paths, env),
                { Version: < PhoneDb.SchemaVersion } => new PhoneHome(paths, env),
                { Version: PhoneDb.SchemaVersion, NumberKeyInStore: true } => new PhoneHome(paths, env),
                _ => null,
            };
        }
        catch (Exception e)
            when (e is DllNotFoundException or TypeInitializationException or SqliteException or System.Text.Json.JsonException or IOException or UnauthorizedAccessException or InvalidOperationException)
        {
            return null;
        }
    }

    internal static DbFacts? ReadFacts(string dbPath)
    {
        if (!File.Exists(dbPath))
            return null;
        using var connection = new SqliteConnection(
            new SqliteConnectionStringBuilder { DataSource = ProbeSource(dbPath), Mode = SqliteOpenMode.ReadOnly, Pooling = false, DefaultTimeout = 1 }.ToString()
        );
        connection.Open();
        using var version = connection.CreateCommand();
        version.CommandText = "PRAGMA user_version";
        var found = version.ExecuteScalar() is long value ? value : 0;
        if (found != PhoneDb.SchemaVersion)
            return new DbFacts(found, false);
        using var setting = connection.CreateCommand();
        setting.CommandText = "SELECT value FROM settings WHERE key = 'number_key'";
        if (setting.ExecuteScalar() is not string json || SettingsJson.ReadString(json) is not { } id)
            return new DbFacts(found, false);
        using var key = connection.CreateCommand();
        key.CommandText = "SELECT nsec, in_store FROM keys WHERE id = $id";
        key.Parameters.AddWithValue("$id", id);
        using var reader = key.ExecuteReader();
        return new DbFacts(found, reader.Read() && reader.IsDBNull(0) && reader.GetInt64(1) == 1);
    }

    private static string ProbeSource(string dbPath)
    {
        var wal = new FileInfo(dbPath + "-wal");
        return wal.Exists && wal.Length > 0 ? dbPath : new Uri(Path.GetFullPath(dbPath)).AbsoluteUri + "?immutable=1";
    }

    private static bool LegacyFolderPresent(string legacyHome, string name, string target)
    {
        var source = Path.Combine(legacyHome, name);
        if (string.Equals(Path.GetFullPath(source), Path.GetFullPath(target), StringComparison.Ordinal))
            return false;
        try
        {
            return Directory.Exists(source) || File.Exists(source) || new FileInfo(source).LinkTarget is not null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return true;
        }
    }

    private static bool FriendLineWaits(string root)
    {
        try
        {
            foreach (var dir in Directory.EnumerateDirectories(root))
            {
                if (IsLineName(Path.GetFileName(dir)) && new DirectoryInfo(dir).LinkTarget is null && FriendDbPresent(Path.Combine(dir, FriendDb)))
                    return true;
            }
        }
        catch (DirectoryNotFoundException)
        {
            return false;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return true;
        }
        return false;
    }

    private static bool FriendDbPresent(string path)
    {
        try
        {
            File.GetAttributes(path);
            return true;
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException)
        {
            return false;
        }
    }

    private static bool IsLineName(string name)
    {
        if (name.Length is 0 or > MaxLineName || !IsLineStart(name[0]))
            return false;
        foreach (var c in name)
        {
            if (!IsLineStart(c) && c != '-')
                return false;
        }
        return true;
    }

    private static bool IsLineStart(char c) => c is >= 'a' and <= 'z' or >= '0' and <= '9';
}

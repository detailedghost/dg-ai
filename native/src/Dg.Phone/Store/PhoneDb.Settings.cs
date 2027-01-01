using System.Runtime.CompilerServices;
using SQLitePCL;

namespace Dg.Phone.Store;

public sealed partial class PhoneDb
{
    [MethodImpl(MethodImplOptions.Synchronized)]
    public string? GetJson(string key)
    {
        using var command = Command("SELECT value FROM settings WHERE key = $key", ("$key", key));
        using var reader = command.ExecuteReader();
        return reader.Read() ? reader.GetString(0) : null;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void SetJson(string key, string json) =>
        Run(
            "INSERT INTO settings (key, value) VALUES ($key, $value) ON CONFLICT(key) DO UPDATE SET value = $value",
            ("$key", key),
            ("$value", json)
        );

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void DeleteJson(string key, string? onlyIfValue = null)
    {
        if (onlyIfValue is null)
            Run("DELETE FROM settings WHERE key = $key", ("$key", key));
        else
            Run(
                "DELETE FROM settings WHERE key = $key AND value = $value",
                ("$key", key),
                ("$value", onlyIfValue)
            );
    }

    /// <summary>False when another process holds the write lock. The command of the SQLite provider would wait for it.</summary>
    [MethodImpl(MethodImplOptions.Synchronized)]
    internal bool TryDeleteJson(string key, string onlyIfValue) =>
        WithoutWaiting(handle =>
        {
            if (raw.sqlite3_prepare_v2(handle, "DELETE FROM settings WHERE key = ? AND value = ?", out var statement) != raw.SQLITE_OK)
                return false;
            using (statement)
            {
                raw.sqlite3_bind_text(statement, 1, key);
                raw.sqlite3_bind_text(statement, 2, onlyIfValue);
                return raw.sqlite3_step(statement) == raw.SQLITE_DONE;
            }
        });

    [MethodImpl(MethodImplOptions.Synchronized)]
    public string SetOnce(string key, string json)
    {
        Run(
            "INSERT OR IGNORE INTO settings (key, value) VALUES ($key, $value)",
            ("$key", key),
            ("$value", json)
        );
        return GetJson(key)!;
    }
}

using System.Runtime.CompilerServices;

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
    public void DeleteJson(string key) =>
        Run("DELETE FROM settings WHERE key = $key", ("$key", key));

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

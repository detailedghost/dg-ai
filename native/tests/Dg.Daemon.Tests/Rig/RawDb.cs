using System.Globalization;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Rig;

internal static class RawDb
{
    public static SqliteConnection Open(string path, bool readOnly = true)
    {
        var builder = new SqliteConnectionStringBuilder
        {
            DataSource = path,
            Mode = readOnly ? SqliteOpenMode.ReadOnly : SqliteOpenMode.ReadWrite,
            Pooling = false,
        };
        var connection = new SqliteConnection(builder.ToString());
        connection.Open();
        return connection;
    }

    public static SqliteConnection Create(string path)
    {
        var builder = new SqliteConnectionStringBuilder
        {
            DataSource = path,
            Mode = SqliteOpenMode.ReadWriteCreate,
            Pooling = false,
        };
        var connection = new SqliteConnection(builder.ToString());
        connection.Open();
        return connection;
    }

    public static void Run(SqliteConnection connection, string sql)
    {
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        command.ExecuteNonQuery();
    }

    public static object? Scalar(SqliteConnection connection, string sql)
    {
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        var value = command.ExecuteScalar();
        return value is DBNull ? null : value;
    }

    public static long Count(SqliteConnection connection, string sql) =>
        Convert.ToInt64(Scalar(connection, sql), CultureInfo.InvariantCulture);

    public static List<Dictionary<string, string>> Rows(SqliteConnection connection, string sql)
    {
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        using var reader = command.ExecuteReader();
        var rows = new List<Dictionary<string, string>>();
        while (reader.Read())
        {
            var row = new Dictionary<string, string>(StringComparer.Ordinal);
            for (var i = 0; i < reader.FieldCount; i++)
                row[reader.GetName(i)] = Cell(reader.IsDBNull(i) ? null : reader.GetValue(i));
            rows.Add(row);
        }
        return rows;
    }

    public static string Cell(object? value) =>
        value switch
        {
            null => "null",
            byte[] bytes => "blob:" + Convert.ToBase64String(bytes),
            string text => "s:" + text,
            long number => "n:" + number.ToString(CultureInfo.InvariantCulture),
            int number => "n:" + number.ToString(CultureInfo.InvariantCulture),
            _ => throw new InvalidOperationException($"unexpected cell type {value.GetType().Name}"),
        };

    public static string Describe(IReadOnlyList<Dictionary<string, string>> rows) =>
        string.Join(
            "\n",
            rows.Select(row => string.Join("|", row.OrderBy(pair => pair.Key, StringComparer.Ordinal).Select(pair => pair.Key + "=" + pair.Value)))
        );

    public static List<string> Tables(SqliteConnection connection) =>
        Rows(connection, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
            .Select(row => row["name"][2..])
            .ToList();
}

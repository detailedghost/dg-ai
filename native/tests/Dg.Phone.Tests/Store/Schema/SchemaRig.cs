using System.Globalization;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Tests.Store.Schema;

internal sealed class SchemaRig : IDisposable
{
    public SchemaRig()
    {
        Dir = Directory.CreateTempSubdirectory("dg-phone-schema-").FullName;
    }

    public string Dir { get; }

    public string DbPath => Path.Combine(Dir, "phone.db");

    public static TheoryData<string> CaseNames() =>
        PhoneFixtures.RowNames("db/upgrade.json", "cases");

    public static JsonElement Case(string name) =>
        PhoneFixtures.Row("db/upgrade.json", "cases", name);

    public static string Golden(string name) => Render(Case(name));

    public void Seed(JsonElement fixtureCase)
    {
        using var connection = Raw(DbPath, SqliteOpenMode.ReadWriteCreate);
        Exec(connection, "PRAGMA synchronous = OFF");
        foreach (var statement in fixtureCase.GetProperty("seed").EnumerateArray())
            Exec(connection, statement.GetString()!);
    }

    public string DumpFile()
    {
        using var connection = Raw(DbPath, SqliteOpenMode.ReadOnly);
        return Dump(connection);
    }

    public void Dispose()
    {
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                Directory.Delete(Dir, recursive: true);
                return;
            }
            catch (IOException) when (attempt < 40)
            {
                Thread.Sleep(50);
            }
        }
    }

    public static SqliteConnection Raw(string path, SqliteOpenMode mode)
    {
        var connection = new SqliteConnection(
            new SqliteConnectionStringBuilder
            {
                DataSource = path,
                Mode = mode,
                Pooling = false,
            }.ToString()
        );
        connection.Open();
        return connection;
    }

    public static void Exec(SqliteConnection connection, string sql)
    {
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        command.ExecuteNonQuery();
    }

    public static long Scalar(SqliteConnection connection, string sql)
    {
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        return Convert.ToInt64(command.ExecuteScalar(), CultureInfo.InvariantCulture);
    }

    public static string Dump(SqliteConnection connection)
    {
        var text = new StringBuilder();
        text.Append(CultureInfo.InvariantCulture, $"user_version {Scalar(connection, "PRAGMA user_version")}\n");
        var tables = new List<string>();
        using (var master = connection.CreateCommand())
        {
            master.CommandText =
                "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY rowid";
            using var reader = master.ExecuteReader();
            while (reader.Read())
            {
                var type = reader.GetString(0);
                var name = reader.GetString(1);
                text.Append(
                    CultureInfo.InvariantCulture,
                    $"master {type}|{name}|{reader.GetString(2)}|{(reader.IsDBNull(3) ? "<null>" : reader.GetString(3))}\n"
                );
                if (type == "table" && !name.StartsWith("sqlite_", StringComparison.Ordinal))
                    tables.Add(name);
            }
        }
        foreach (var table in tables)
        {
            using var command = connection.CreateCommand();
            command.CommandText = $"SELECT * FROM \"{table}\" ORDER BY rowid";
            using var reader = command.ExecuteReader();
            text.Append(CultureInfo.InvariantCulture, $"table {table}\n");
            for (var i = 0; i < reader.FieldCount; i++)
                text.Append(CultureInfo.InvariantCulture, $"column {reader.GetName(i)}\n");
            while (reader.Read())
            {
                for (var i = 0; i < reader.FieldCount; i++)
                {
                    text.Append(
                        reader.IsDBNull(i) ? "N"
                        : reader.GetFieldType(i) == typeof(long) ? $"I{reader.GetInt64(i)}"
                        : $"S{reader.GetString(i)}"
                    );
                    text.Append('\u001f');
                }
                text.Append('\n');
            }
        }
        return text.ToString();
    }

    private static string Render(JsonElement fixtureCase)
    {
        var text = new StringBuilder();
        text.Append(
            CultureInfo.InvariantCulture,
            $"user_version {fixtureCase.GetProperty("userVersion").GetInt64()}\n"
        );
        foreach (var row in fixtureCase.GetProperty("master").EnumerateArray())
        {
            var sql = row.GetProperty("sql");
            text.Append(
                CultureInfo.InvariantCulture,
                $"master {row.Text("type")}|{row.Text("name")}|{row.Text("tbl_name")}|{(sql.ValueKind == JsonValueKind.Null ? "<null>" : sql.GetString())}\n"
            );
        }
        foreach (var table in fixtureCase.GetProperty("tables").EnumerateArray())
        {
            text.Append(CultureInfo.InvariantCulture, $"table {table.Text("name")}\n");
            foreach (var column in table.GetProperty("columns").EnumerateArray())
                text.Append(CultureInfo.InvariantCulture, $"column {column.GetString()}\n");
            foreach (var row in table.GetProperty("rows").EnumerateArray())
            {
                foreach (var cell in row.EnumerateArray())
                {
                    text.Append(
                        cell.ValueKind switch
                        {
                            JsonValueKind.Null => "N",
                            JsonValueKind.Number => $"I{cell.GetInt64()}",
                            _ => $"S{cell.GetString()}",
                        }
                    );
                    text.Append('\u001f');
                }
                text.Append('\n');
            }
        }
        return text.ToString();
    }
}

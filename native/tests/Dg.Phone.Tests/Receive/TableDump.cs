using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Dg.Phone.Store;

namespace Dg.Phone.Tests.Receive;

internal static partial class TableDump
{
    [GeneratedRegex(@"^(phone-notice-\d+-)[0-9a-f]{8}$")]
    private static partial Regex NoticeId();

    public static List<Dictionary<string, object?>> Rows(PhoneDb db, string sql)
    {
        lock (db)
            return ReadRows(db, sql);
    }

    private static List<Dictionary<string, object?>> ReadRows(PhoneDb db, string sql)
    {
        using var command = db.Connection.CreateCommand();
        command.CommandText = sql;
        using var reader = command.ExecuteReader();
        List<Dictionary<string, object?>> rows = [];
        while (reader.Read())
        {
            Dictionary<string, object?> row = [];
            for (var i = 0; i < reader.FieldCount; i++)
                row[reader.GetName(i)] = reader.IsDBNull(i) ? null : reader.GetValue(i);
            rows.Add(row);
        }
        return rows;
    }

    private static readonly (string Name, string Sql)[] RosterTables =
    [
        ("identities", "SELECT handle, key_id, runtime FROM identities ORDER BY handle"),
        ("roster_sent", "SELECT npub, hash FROM roster_sent ORDER BY npub"),
        ("roster_held", "SELECT npub, body, intent FROM roster_held ORDER BY npub"),
    ];

    public static JsonObject Roster(PhoneDb db)
    {
        JsonObject tables = [];
        foreach (var (name, sql) in RosterTables)
        {
            JsonArray rows = [];
            foreach (var row in Rows(db, sql))
            {
                JsonObject entry = [];
                foreach (var (column, value) in row)
                    entry[column] = Node(value);
                rows.Add((JsonNode?)entry);
            }
            tables[name] = rows;
        }
        return tables;
    }

    private static readonly (string Name, string Sql)[] FixtureTables =
    [
        ("messages", "SELECT * FROM messages ORDER BY ts, sender, text, id"),
        ("contacts", "SELECT * FROM contacts ORDER BY handle"),
        ("invites", "SELECT * FROM invites ORDER BY secret"),
        ("threads", "SELECT * FROM threads ORDER BY id"),
        ("thread_members", "SELECT * FROM thread_members ORDER BY thread_id, npub"),
        ("pending_threads", "SELECT * FROM pending_threads ORDER BY rumor_id"),
        (
            "image_fetches",
            "SELECT message_id, sender, key_id, x, ox, size, key, nonce, deadline FROM image_fetches ORDER BY message_id"
        ),
        ("contact_exts", "SELECT * FROM contact_exts ORDER BY npub, ext"),
        ("early_receipts", "SELECT * FROM early_receipts ORDER BY id, signer"),
        ("settings", "SELECT key, value FROM settings ORDER BY key"),
    ];

    public static JsonObject Fixture(PhoneDb db)
    {
        JsonObject tables = [];
        foreach (var (name, sql) in FixtureTables)
        {
            JsonArray rows = [];
            foreach (var row in Rows(db, sql))
            {
                JsonObject entry = [];
                foreach (var (column, value) in row)
                    entry[column] = Node(value);
                rows.Add((JsonNode?)entry);
            }
            tables[name] = rows;
        }
        return tables;
    }

    private static JsonNode? Node(object? value) =>
        value switch
        {
            null => null,
            long number => JsonValue.Create(number),
            double number => JsonValue.Create(number),
            string text => JsonValue.Create(NoticeId().Replace(text, "$1*")),
            _ => JsonValue.Create(value.ToString()),
        };
}

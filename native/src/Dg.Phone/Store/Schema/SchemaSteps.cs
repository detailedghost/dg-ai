using Microsoft.Data.Sqlite;

namespace Dg.Phone.Store.Schema;

internal static class SchemaSteps
{
    public static void Run(SqliteConnection connection, long version)
    {
        switch (version)
        {
            case 1:
                Step1(connection);
                break;
            case 2:
                Exec(
                    connection,
                    "ALTER TABLE invites ADD COLUMN relays TEXT NOT NULL DEFAULT '[]'"
                );
                break;
            case 3:
            case 4:
                MigrateThreads(connection);
                break;
            case 5:
                Step5(connection);
                break;
            case 6:
                Step6(connection);
                break;
            case 7:
                Step7(connection);
                break;
            case 8:
                Step8(connection);
                break;
            case 9:
                Step9(connection);
                break;
            case 10:
                Step10(connection);
                break;
            default:
                throw new ArgumentOutOfRangeException(nameof(version), version, null);
        }
    }

    private static void Step1(SqliteConnection c)
    {
        Exec(
            c,
            Table(
                "keys",
                3,
                "id TEXT PRIMARY KEY",
                "nsec TEXT",
                "in_store INTEGER NOT NULL DEFAULT 0",
                "created_at INTEGER NOT NULL"
            )
        );
        Exec(
            c,
            Table(
                "contacts",
                3,
                "npub TEXT PRIMARY KEY",
                "handle TEXT NOT NULL UNIQUE",
                "relays TEXT NOT NULL",
                "key_id TEXT NOT NULL REFERENCES keys(id)",
                "added_at INTEGER NOT NULL",
                "via TEXT NOT NULL"
            )
        );
        Exec(
            c,
            Table(
                "invites",
                3,
                "secret TEXT PRIMARY KEY",
                "expires_at INTEGER NOT NULL",
                "as_name TEXT NOT NULL",
                "name TEXT",
                "key_id TEXT NOT NULL REFERENCES keys(id)"
            )
        );
        Exec(
            c,
            Table(
                "messages",
                3,
                "id TEXT PRIMARY KEY",
                "direction TEXT NOT NULL CHECK (direction IN ('in', 'out'))",
                "ts INTEGER NOT NULL",
                "sender TEXT NOT NULL",
                "contact TEXT NOT NULL",
                "text TEXT NOT NULL",
                "call INTEGER NOT NULL DEFAULT 0",
                "read_at INTEGER",
                "attempts INTEGER NOT NULL DEFAULT 0"
            )
        );
        Exec(c, "CREATE INDEX idx_messages_ts ON messages(ts)");
        Exec(
            c,
            "CREATE INDEX idx_messages_unread ON messages(ts) WHERE direction = 'in' AND read_at IS NULL"
        );
        Exec(c, "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT");
    }

    private static void MigrateThreads(SqliteConnection c)
    {
        if (!TableExists(c, "threads"))
        {
            Exec(
                c,
                Table(
                    "threads",
                    2,
                    "id TEXT PRIMARY KEY",
                    "handle TEXT NOT NULL UNIQUE",
                    "subject TEXT NOT NULL",
                    "key_id TEXT NOT NULL REFERENCES keys(id)",
                    "created_at INTEGER NOT NULL",
                    "via TEXT NOT NULL"
                )
            );
        }
        if (!TableExists(c, "thread_members"))
        {
            Exec(
                c,
                Table(
                    "thread_members",
                    2,
                    "thread_id TEXT NOT NULL REFERENCES threads(id)",
                    "npub TEXT NOT NULL",
                    "PRIMARY KEY (thread_id, npub)"
                )
            );
        }
        if (!TableExists(c, "pending_threads"))
        {
            Exec(
                c,
                Table(
                    "pending_threads",
                    2,
                    "rumor_id TEXT PRIMARY KEY",
                    "room_id TEXT NOT NULL",
                    "sender TEXT NOT NULL",
                    "members TEXT NOT NULL",
                    "subject TEXT",
                    "text TEXT NOT NULL",
                    "ts INTEGER NOT NULL",
                    "noticed INTEGER NOT NULL DEFAULT 0",
                    "received_at INTEGER NOT NULL DEFAULT 0"
                )
            );
        }
        if (!ColumnExists(c, "messages", "thread_id"))
        {
            Exec(c, "ALTER TABLE messages ADD COLUMN thread_id TEXT REFERENCES threads(id)");
        }
        if (TableExists(c, "pending_threads") && !ColumnExists(c, "pending_threads", "received_at"))
        {
            Exec(
                c,
                "ALTER TABLE pending_threads ADD COLUMN received_at INTEGER NOT NULL DEFAULT 0"
            );
            Exec(c, "UPDATE pending_threads SET received_at = ts WHERE received_at = 0");
        }
        Exec(c, "CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id)");
    }

    private static void Step5(SqliteConnection c)
    {
        Exec(c, "ALTER TABLE messages ADD COLUMN file TEXT");
        Exec(c, "ALTER TABLE messages ADD COLUMN phi INTEGER NOT NULL DEFAULT 0");
        Exec(
            c,
            Table(
                "outbox",
                3,
                "sha256 TEXT PRIMARY KEY",
                "key_id TEXT NOT NULL",
                "created_at INTEGER NOT NULL",
                "phi INTEGER NOT NULL DEFAULT 0"
            )
        );
        Exec(
            c,
            Table(
                "outbox_recipients",
                3,
                "sha256 TEXT NOT NULL REFERENCES outbox(sha256) ON DELETE CASCADE",
                "pubkey TEXT NOT NULL",
                "PRIMARY KEY (sha256, pubkey)"
            )
        );
    }

    private static void Step6(SqliteConnection c)
    {
        Exec(c, "ALTER TABLE messages ADD COLUMN received_at INTEGER NOT NULL DEFAULT 0");
        Exec(c, "UPDATE messages SET received_at = ts");
        Exec(
            c,
            Table(
                "image_fetches",
                3,
                "message_id TEXT PRIMARY KEY",
                "sender TEXT NOT NULL",
                "key_id TEXT NOT NULL",
                "x TEXT NOT NULL",
                "ox TEXT NOT NULL",
                "size INTEGER NOT NULL",
                "key TEXT NOT NULL",
                "nonce TEXT NOT NULL",
                "attempts INTEGER NOT NULL DEFAULT 0",
                "next_at INTEGER NOT NULL",
                "deadline INTEGER NOT NULL"
            )
        );
        Exec(c, "ALTER TABLE pending_threads ADD COLUMN phi INTEGER NOT NULL DEFAULT 0");
        Exec(
            c,
            Table("expired_ids", 3, "id TEXT PRIMARY KEY", "expires_at INTEGER NOT NULL")
        );
    }

    private static void Step7(SqliteConnection c)
    {
        Exec(c, "ALTER TABLE messages ADD COLUMN delivered_at INTEGER");
        Exec(c, "ALTER TABLE contacts ADD COLUMN last_seen INTEGER");
        Exec(
            c,
            Table(
                "pings",
                3,
                "id TEXT PRIMARY KEY",
                "contact TEXT NOT NULL",
                "sender TEXT NOT NULL",
                "sent_at INTEGER NOT NULL",
                "delivered_at INTEGER",
                "busy_at INTEGER"
            )
        );
        Exec(
            c,
            Table(
                "early_receipts",
                3,
                "id TEXT NOT NULL",
                "signer TEXT NOT NULL",
                "recipient TEXT NOT NULL",
                "at INTEGER NOT NULL",
                "PRIMARY KEY (id, signer)"
            )
        );
    }

    private static void Step8(SqliteConnection c) =>
        Exec(
            c,
            Table(
                "vault_items",
                3,
                "id TEXT PRIMARY KEY",
                "name TEXT NOT NULL UNIQUE",
                "sender TEXT NOT NULL",
                "type TEXT NOT NULL",
                "size INTEGER NOT NULL",
                "key_period TEXT NOT NULL",
                "created_at INTEGER NOT NULL",
                "expires_at INTEGER NOT NULL"
            )
        );

    private static void Step9(SqliteConnection c)
    {
        Exec(c, "ALTER TABLE messages ADD COLUMN ext TEXT");
        Exec(c, "ALTER TABLE messages ADD COLUMN peer_ext TEXT");
        Exec(c, "ALTER TABLE vault_items ADD COLUMN ext TEXT");
        Exec(
            c,
            Table(
                "ext_reads",
                3,
                "message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE",
                "ext TEXT NOT NULL",
                "read_at INTEGER NOT NULL",
                "PRIMARY KEY (message_id, ext)"
            )
        );
        Exec(
            c,
            Table(
                "contact_exts",
                3,
                "npub TEXT NOT NULL REFERENCES contacts(npub) ON DELETE CASCADE",
                "ext TEXT NOT NULL",
                "last_seen INTEGER NOT NULL",
                "PRIMARY KEY (npub, ext)"
            )
        );
    }

    private static void Step10(SqliteConnection c)
    {
        Exec(c, "ALTER TABLE contacts ADD COLUMN origin_npub TEXT");
        Exec(c, "ALTER TABLE contacts ADD COLUMN runtime TEXT");
        Exec(
            c,
            Table(
                "identities",
                3,
                "handle TEXT PRIMARY KEY",
                "key_id TEXT NOT NULL",
                "runtime TEXT NOT NULL"
            )
        );
        Exec(
            c,
            Table(
                "roster_sent",
                3,
                "npub TEXT PRIMARY KEY",
                "hash TEXT NOT NULL",
                "at INTEGER NOT NULL"
            )
        );
        Exec(
            c,
            Table(
                "roster_held",
                3,
                "npub TEXT PRIMARY KEY",
                "body TEXT NOT NULL",
                "intent TEXT NOT NULL",
                "at INTEGER NOT NULL"
            )
        );
    }

    private static string Table(string name, int indent, params ReadOnlySpan<string> columns)
    {
        var inner = new string('\t', indent + 1);
        return $"CREATE TABLE {name} (\n{inner}{string.Join($",\n{inner}", columns)}\n{new string('\t', indent)}) STRICT";
    }

    private static bool TableExists(SqliteConnection c, string name)
    {
        using var command = c.CreateCommand();
        command.CommandText = "SELECT name FROM sqlite_master WHERE type = 'table' AND name = $name";
        command.Parameters.AddWithValue("$name", name);
        using var reader = command.ExecuteReader();
        return reader.Read();
    }

    private static bool ColumnExists(SqliteConnection c, string table, string column)
    {
        using var command = c.CreateCommand();
        command.CommandText = $"PRAGMA table_info({table})";
        using var reader = command.ExecuteReader();
        while (reader.Read())
        {
            if (reader.GetString(1) == column)
                return true;
        }
        return false;
    }

    private static void Exec(SqliteConnection c, string sql) => PhoneSchema.Exec(c, sql);
}

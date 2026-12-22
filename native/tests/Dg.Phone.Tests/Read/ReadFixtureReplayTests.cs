using System.Globalization;
using System.Text;
using System.Text.Json;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Tests.Read;

public sealed class ReadFixtureReplayTests
{
    private const string File = "read/cases.json";

    public static TheoryData<string> Names => PhoneFixtures.RowNames(File, "rows");

    [Theory]
    [MemberData(nameof(Names))]
    public async Task Run_FixtureCase_GivesTheBunStdoutAndTables(string name)
    {
        using var document = PhoneFixtures.Load(File);
        var root = document.RootElement;
        var row = root.GetProperty("rows").EnumerateArray().Single(r => r.Text("name") == name);
        using var rig = new ReadRig();
        Seed(rig, root, row.GetProperty("seed"));
        var token = root.Text("root");

        foreach (var run in row.GetProperty("runs").EnumerateArray())
        {
            var label = $"{name}/{run.Text("name")}";
            var inserts = run.GetProperty("inserts").EnumerateArray().ToList();
            var added = 0;
            using var other = rig.OtherConnection();
            foreach (var statement in run.GetProperty("presql").EnumerateArray())
                PhoneDbHarness.Seed(rig.Db, statement.GetString()!);
            var seams = rig.Seams(elapsed =>
            {
                while (added < inserts.Count && inserts[added].GetProperty("atMs").GetDouble() <= elapsed)
                    AddAll(other, root, inserts[added++].GetProperty("messages"));
            });
            var start = rig.ClockMs;

            var result = await rig.RunAsync(seams, Argv(run), Env(run));

            var separator = JsonEncodedText.Encode(Path.DirectorySeparatorChar.ToString()).ToString();
            var filesDir = JsonEncodedText.Encode(rig.Paths.PhoneRoot).ToString() + separator + "files" + separator;
            var bunStdout = run.Text("stdout").Replace($"{token}/files/", filesDir, StringComparison.Ordinal).Replace(token, rig.Paths.PhoneRoot, StringComparison.Ordinal);
            if (run.GetProperty("status").ValueKind == JsonValueKind.Object)
            {
                Assert.Equal(NativeStdout(label, bunStdout, rig, root), result.Stdout);
                continue;
            }
            Assert.Equal(run.GetProperty("error").ValueKind == JsonValueKind.Null ? "" : $"dg agent: {run.Text("error")}\n", result.Stderr);
            Assert.Equal(run.GetProperty("exit").GetInt32(), result.Exit);
            Assert.Equal(bunStdout, result.Stdout);
            Assert.Equal(run.GetProperty("elapsedMs").GetDouble(), rig.ClockMs - start);
            Assert.Equal(Tables(run.GetProperty("tables")), Tables(rig));
        }
    }

    internal static void Seed(ReadRig rig, JsonElement root, JsonElement seed)
    {
        var labels = root.GetProperty("keyLabels");
        if (seed.TryGetProperty("fileKeys", out var keys))
        {
            foreach (var key in keys.EnumerateArray())
                PhoneDbHarness.Seed(
                    rig.Db,
                    "INSERT INTO keys (id, nsec, in_store, created_at) VALUES ($id, $nsec, 0, $at)",
                    ("$id", key.GetString()),
                    ("$nsec", labels.GetProperty(key.GetString()!).Text("nsec")),
                    ("$at", PhoneDbHarness.Start)
                );
        }
        if (seed.TryGetProperty("selfName", out var self))
            rig.Db.SetJson("number", $$"""{"secret":"s","as":"{{self.GetString()}}"}""");
        foreach (var contact in seed.GetProperty("contacts").EnumerateArray())
            PhoneStore.AddContact(
                rig.Db,
                new ContactRecord(contact.Text("npub"), contact.Text("handle"), [], "default", PhoneDbHarness.Start, "accept", null, null, null)
            );
        foreach (var thread in seed.GetProperty("threads").EnumerateArray())
            rig.Db.InsertThread(new ThreadRow(thread.Text("id"), thread.Text("handle"), thread.Text("subject"), "default", PhoneDbHarness.Start, "listen"));
        AddAll(rig.Db, root, seed.GetProperty("messages"));
        if (seed.TryGetProperty("delivered", out var delivered))
        {
            foreach (var item in delivered.EnumerateArray())
                rig.Db.MarkDelivered(item.Text("id"), Resolve(root, item.Text("signer")), Resolve(root, item.Text("to")), PhoneDbHarness.Start - 60);
        }
    }

    internal static void AddAll(PhoneDb db, JsonElement root, JsonElement messages)
    {
        foreach (var message in messages.EnumerateArray())
            db.AddMessage(
                new MessageWrite(
                    message.Text("id"),
                    message.TryGetProperty("direction", out var direction) ? direction.GetString()! : "in",
                    message.GetProperty("ts").GetInt64(),
                    Resolve(root, message.Text("sender")),
                    Resolve(root, message.Text("contact")),
                    message.Text("text"),
                    message.TryGetProperty("call", out var call) ? call.GetInt64() : 0,
                    ThreadId: Optional(message, "thread_id"),
                    File: Optional(message, "file"),
                    Phi: message.TryGetProperty("phi", out var phi) && phi.GetBoolean(),
                    Ext: Optional(message, "ext"),
                    PeerExt: Optional(message, "peer_ext")
                )
            );
    }

    private static string Resolve(JsonElement root, string value)
    {
        var prefix = root.Text("keyPrefix");
        return value.StartsWith(prefix, StringComparison.Ordinal)
            ? root.GetProperty("keyLabels").GetProperty(value[prefix.Length..]).Text("npub")
            : value;
    }

    private static string? Optional(JsonElement element, string property) =>
        element.TryGetProperty(property, out var value) ? value.GetString() : null;

    private static List<string> Argv(JsonElement run)
    {
        var args = run.GetProperty("args");
        List<string> argv = [run.Text("verb")];
        Option(args, "count", "-n", argv);
        Option(args, "as", "--as", argv);
        Option(args, "for", "--for", argv);
        Flag(args, "meta", "--meta", argv);
        Flag(args, "new", "--new", argv);
        Flag(args, "untilMessage", "--until-message", argv);
        if (args.TryGetProperty("handle", out var handle))
            argv.Add(handle.GetString()!);
        return argv;
    }

    private static void Option(JsonElement args, string key, string flag, List<string> argv)
    {
        if (!args.TryGetProperty(key, out var value))
            return;
        argv.Add(flag);
        argv.Add(value.GetString()!);
    }

    private static void Flag(JsonElement args, string key, string flag, List<string> argv)
    {
        if (args.TryGetProperty(key, out var value) && value.GetBoolean())
            argv.Add(flag);
    }

    private static Dictionary<string, string?> Env(JsonElement run) =>
        run.GetProperty("env").EnumerateObject().ToDictionary(p => p.Name, p => (string?)p.Value.GetString());

    private static List<string> Tables(JsonElement tables)
    {
        List<string> lines = [];
        foreach (var table in tables.EnumerateObject())
        {
            foreach (var row in table.Value.EnumerateArray())
            {
                var line = new StringBuilder(table.Name).Append(':');
                foreach (var column in row.EnumerateObject())
                    line.Append(column.Name).Append('=').Append(column.Value.ValueKind switch
                    {
                        JsonValueKind.String => "s" + column.Value.GetString(),
                        JsonValueKind.Null => "null",
                        _ => "n" + column.Value.GetRawText(),
                    }).Append('|');
                lines.Add(line.ToString());
            }
        }
        return lines;
    }

    internal static List<string> Tables(ReadRig rig)
    {
        List<string> lines = [];
        var connection = rig.Db.Connection;
        List<string> names = [];
        using (var list = connection.CreateCommand())
        {
            list.CommandText = "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name";
            using var reader = list.ExecuteReader();
            while (reader.Read())
                names.Add(reader.GetString(0));
        }
        foreach (var name in names)
        {
            using var select = connection.CreateCommand();
            select.CommandText = $"SELECT * FROM \"{name}\" ORDER BY rowid";
            using var rows = select.ExecuteReader();
            while (rows.Read())
            {
                var line = new StringBuilder(name).Append(':');
                for (var i = 0; i < rows.FieldCount; i++)
                    line.Append(rows.GetName(i)).Append('=').Append(
                        rows.IsDBNull(i)
                            ? "null"
                            : rows.GetValue(i) is string text ? "s" + text : "n" + Convert.ToString(rows.GetValue(i), CultureInfo.InvariantCulture)
                    ).Append('|');
                lines.Add(line.ToString());
            }
        }
        return lines;
    }

    private static string NativeStdout(string label, string bunStdout, ReadRig rig, JsonElement root)
    {
        var me = root.GetProperty("keyLabels").GetProperty("me").Text("npub");
        string RoomOut(string id, long ts, string text, string peer) =>
            $"{{\"id\":\"{id}\",\"ts\":{ts},\"thread\":\"#crew\",\"handle\":\"+dg/{peer}\",\"from\":\"{me}\",\"text\":\"{text}\",\"line\":\"[#crew] +dg/{peer}: {text}\",\"delivered\":false}}\n";
        var start = PhoneDbHarness.Start;
        return label switch
        {
            "room-out-rows-of-another-extension/unread-as-a2" => bunStdout + RoomOut("r02", start - 20, "room out of a1", "agent-a1"),
            "room-out-rows-of-another-extension/unread-as-a2-again" => "",
            "room-out-rows-of-another-extension/unread-as-a1" => bunStdout + RoomOut("r04", start - 5, "room out of a2", "agent-a2"),
            "room-out-row-reaches-a-watcher/watch-as-a2" => RoomOut("r02", start - 20, "room out of a1", "agent-a1"),
            "equal-timestamps/messages" => Reordered(bunStdout, "t-b", "t-a", "t-c"),
            "equal-timestamps/messages-count-2" =>
                $"{{\"id\":\"t-a\",\"ts\":{start - 50},\"direction\":\"in\",\"handle\":\"+alice\",\"from\":\"npub1alice\",\"text\":\"inserted second\",\"read\":false}}\n"
                + Reordered(bunStdout, "t-c"),
            "equal-timestamps/unread" => Reordered(bunStdout, "t-b", "t-a", "t-c"),
            "equal-timestamps-watch/watch" => Reordered(bunStdout, "t-b", "t-a", "t-c"),
            _ => throw new InvalidOperationException($"{label} has no native expectation"),
        };
    }

    private static string Reordered(string stdout, params string[] ids)
    {
        var lines = stdout.Split('\n', StringSplitOptions.RemoveEmptyEntries);
        return string.Concat(ids.Select(id => lines.Single(l => l.Contains($"\"id\":\"{id}\"", StringComparison.Ordinal)) + "\n"));
    }
}

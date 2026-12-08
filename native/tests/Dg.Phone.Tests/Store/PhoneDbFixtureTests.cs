using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Dg.Phone.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Tests.Store;

public sealed class PhoneDbFixtureTests
{
    private const string File = "db/store.json";

    public static TheoryData<string> CaseNames => PhoneFixtures.RowNames(File, "cases");

    [Theory]
    [MemberData(nameof(CaseNames))]
    public void Replay_FixtureSteps_ProduceTheResultsAndRowsTheBunStoreProduced(string name)
    {
        var fixture = PhoneFixtures.Row(File, "cases", name);
        using var root = PhoneFixtures.Load(File);
        var mask = root.RootElement.GetProperty("idMask");
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();

        foreach (var step in fixture.GetProperty("steps").EnumerateArray())
        {
            var op = step.Text("op");
            var expectedThrows = step.TryGetProperty("throws", out _);
            var outcome = Run(db, harness.Time, op, step.GetProperty("args"), out var result);

            Assert.True(
                expectedThrows == !outcome,
                $"{name}: {op} {(expectedThrows ? "did not throw" : "threw")}"
            );
            if (step.TryGetProperty("result", out var expected))
                Assert.Equal(Compact(expected), result);
        }

        var expectedTables = fixture.GetProperty("tables");
        var actualTables = Dump(db.Connection, mask.Text("pattern"), mask.Text("replacement"));
        foreach (var table in expectedTables.EnumerateObject())
            Assert.Equal(Compact(table.Value), actualTables[table.Name]);
        Assert.Equal(expectedTables.EnumerateObject().Select(t => t.Name), actualTables.Keys);
    }

    private static bool Run(
        PhoneDb db,
        MutableTime time,
        string op,
        JsonElement a,
        out string result
    )
    {
        try
        {
            result = Json(Apply(db, time, op, a));
            return true;
        }
        catch (Exception e) when (e is SqliteException or PhoneStoreException)
        {
            result = "";
            return false;
        }
    }

    private static object? Apply(PhoneDb db, MutableTime time, string op, JsonElement a)
    {
        switch (op)
        {
            case "clock":
                time.Seconds = Int(a, "now");
                return null;
            case "sql":
                PhoneDbHarness.Execute(db.Connection, Str(a, "sql"), Params(a));
                return null;
            case "addMessage":
                return db.AddMessage(
                    new MessageWrite(
                        Str(a, "id"),
                        Str(a, "direction"),
                        Int(a, "ts"),
                        Str(a, "sender"),
                        Str(a, "contact"),
                        Str(a, "text"),
                        Int(a, "call"),
                        OptStr(a, "thread_id"),
                        OptStr(a, "file"),
                        a.TryGetProperty("phi", out var phi) && phi.GetBoolean(),
                        OptStr(a, "ext"),
                        OptStr(a, "peer_ext")
                    )
                );
            case "markRead":
                db.MarkRead(Strs(a, "ids"));
                return null;
            case "bumpAttempts":
                return db.BumpAttempts(Str(a, "id"));
            case "markDelivered":
                return db.MarkDelivered(Str(a, "id"), Str(a, "signer"), Str(a, "to"), Int(a, "at"));
            case "markDeliveredBurst":
                for (var i = 0; i < Int(a, "count"); i++)
                    db.MarkDelivered(
                        $"{Str(a, "prefix")}{i}",
                        Str(a, "signer"),
                        Str(a, "to"),
                        Int(a, "at") + i
                    );
                return null;
            case "markBusy":
                return db.MarkBusy(Str(a, "id"), Str(a, "signer"), Str(a, "to"), Int(a, "at"));
            case "touchLastSeen":
                return db.TouchLastSeen(Str(a, "npub"), Int(a, "at"));
            case "touchContactExt":
                db.TouchContactExt(Str(a, "npub"), Str(a, "ext"), Int(a, "at"));
                return null;
            case "touchContactExtBurst":
                for (var i = 0; i < Int(a, "count"); i++)
                    db.TouchContactExt(Str(a, "npub"), $"{Str(a, "prefix")}{i}", Int(a, "at") + i);
                return null;
            case "insertContact":
                return db.InsertContact(ContactOf(a));
            case "putContact":
                db.PutContact(ContactOf(a));
                return null;
            case "setContactKeyId":
                db.SetContactKeyId(Str(a, "npub"), Str(a, "key_id"));
                return null;
            case "removeContact":
                return PhoneStore.RemoveContact(db, Str(a, "handle")).Handle;
            case "putIdentity":
                db.PutIdentity(Str(a, "handle"), Str(a, "key_id"), Str(a, "runtime"));
                return null;
            case "removeIdentity":
                db.RemoveIdentity(Str(a, "handle"));
                return null;
            case "writeRosterSent":
                db.WriteRosterSent(Str(a, "npub"), Str(a, "hash"));
                return null;
            case "clearRosterSent":
                db.ClearRosterSent(Str(a, "npub"));
                return null;
            case "holdRoster":
                db.HoldRoster(Str(a, "npub"), Str(a, "body"), Str(a, "intent"));
                return null;
            case "takeHeldRoster":
                return db.TakeHeldRoster(Str(a, "npub"));
            case "consumeInvite":
                return PhoneStore.ConsumeInvite(db, Str(a, "secret"));
            case "insertThread":
                db.InsertThread(
                    new ThreadRow(
                        Str(a, "id"),
                        Str(a, "handle"),
                        Str(a, "subject"),
                        Str(a, "key_id"),
                        Int(a, "created_at"),
                        Str(a, "via")
                    )
                );
                return null;
            case "insertThreadMember":
                db.InsertThreadMember(Str(a, "thread_id"), Str(a, "npub"));
                return null;
            case "insertPending":
                return db.InsertPending(
                    new PendingThreadWrite(
                        Str(a, "rumor_id"),
                        Str(a, "room_id"),
                        Str(a, "sender"),
                        Str(a, "members"),
                        OptStr(a, "subject"),
                        Str(a, "text"),
                        Int(a, "ts"),
                        a.TryGetProperty("phi", out var pending) && pending.GetBoolean()
                    )
                );
            case "deletePending":
                db.DeletePending(Strs(a, "ids"));
                return null;
            case "syncHeldNotice":
                db.SyncHeldNotice();
                return null;
            case "upsertHeldNotice":
                db.UpsertHeldNotice(Str(a, "text"));
                return null;
            case "addImageFetch":
                db.AddImageFetch(
                    new ImageFetchWrite(
                        Str(a, "message_id"),
                        Str(a, "sender"),
                        Str(a, "key_id"),
                        Str(a, "x"),
                        Str(a, "ox"),
                        Int(a, "size"),
                        Str(a, "key"),
                        Str(a, "nonce"),
                        Int(a, "next_at"),
                        Int(a, "deadline")
                    )
                );
                return null;
            case "retryImageFetchesFrom":
                db.RetryImageFetchesFrom(Str(a, "sender"), Int(a, "now"));
                return null;
            case "deferImageFetch":
                db.DeferImageFetch(Str(a, "id"), Int(a, "attempts"), Int(a, "next_at"));
                return null;
            case "finishImage":
                db.FinishImage(Str(a, "id"), Str(a, "text"), OptStr(a, "file"));
                return null;
            case "addVaultItem":
                return db.AddVaultItem(
                    new VaultItemRow(
                        Str(a, "id"),
                        Str(a, "name"),
                        Str(a, "sender"),
                        Str(a, "type"),
                        Int(a, "size"),
                        Str(a, "key_period"),
                        Int(a, "created_at"),
                        Int(a, "expires_at"),
                        OptStr(a, "ext")
                    )
                );
            case "removeVaultItem":
                db.RemoveVaultItem(Str(a, "id"));
                return null;
            case "pruneMessages":
                db.PruneMessages();
                return null;
            case "writeCursor":
                PhoneStore.WriteCursor(db, Int(a, "cursor"));
                return null;
            case "bumpAdmissionEpoch":
                return PhoneStore.BumpAdmissionEpoch(db);
            case "notePhoneDrift":
                PhoneStore.NotePhoneDrift(db, Str(a, "token"), Str(a, "text"), Int(a, "now"));
                return null;
            case "addPhoneNotice":
                PhoneStore.AddPhoneNotice(db, Str(a, "text"), Int(a, "now"));
                return null;
            case "set":
                db.SetJson(Str(a, "key"), Str(a, "json"));
                return null;
            case "setOnce":
                using (var stored = JsonDocument.Parse(db.SetOnce(Str(a, "key"), Str(a, "json"))))
                    return stored.RootElement.Clone();
            case "numberKeyId":
                return PhoneStore.NumberKeyId(db);
            case "getKey":
                return db.GetKey(Str(a, "id"));
            case "putKey":
                db.PutKey(new KeyWrite(Str(a, "id"), OptStr(a, "nsec"), Int(a, "in_store")));
                return null;
            case "ensureKeyRow":
                return db.EnsureKeyRow(Str(a, "id"), () => (OptStr(a, "nsec"), Int(a, "in_store")));
            case "markKeyInStore":
                return PhoneStore.MarkKeyInStore(
                    db,
                    Str(a, "id"),
                    Convert.FromHexString(Str(a, "sk"))
                );
            default:
                throw new InvalidOperationException(
                    $"the fixture names an op the test does not run: {op}"
                );
        }
    }

    private static string Str(JsonElement a, string key) => a.GetProperty(key).GetString()!;

    private static long Int(JsonElement a, string key) => a.GetProperty(key).GetInt64();

    private static string? OptStr(JsonElement a, string key) =>
        a.TryGetProperty(key, out var value) ? value.GetString() : null;

    private static string[] Strs(JsonElement a, string key) =>
        [.. a.GetProperty(key).EnumerateArray().Select(e => e.GetString()!)];

    private static ContactWrite ContactOf(JsonElement a) =>
        new(
            Str(a, "npub"),
            Str(a, "handle"),
            Str(a, "relays"),
            Str(a, "key_id"),
            Int(a, "added_at"),
            Str(a, "via"),
            OptStr(a, "origin_npub"),
            OptStr(a, "runtime")
        );

    private static (string, object?)[] Params(JsonElement a) =>
        a.TryGetProperty("params", out var bag)
            ?
            [
                .. bag.EnumerateObject()
                    .Select(p =>
                        (
                            "$" + p.Name,
                            (object?)(
                                p.Value.ValueKind switch
                                {
                                    JsonValueKind.String => p.Value.GetString(),
                                    JsonValueKind.Number => p.Value.GetInt64(),
                                    _ => null,
                                }
                            )
                        )
                    ),
            ]
            : [];

    private static string Json(object? value)
    {
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream))
        {
            switch (value)
            {
                case null:
                    writer.WriteNullValue();
                    break;
                case bool flag:
                    writer.WriteBooleanValue(flag);
                    break;
                case long number:
                    writer.WriteNumberValue(number);
                    break;
                case string text:
                    writer.WriteStringValue(text);
                    break;
                case JsonElement element:
                    element.WriteTo(writer);
                    break;
                case KeyRow key:
                    writer.WriteStartObject();
                    writer.WriteString("id", key.Id);
                    if (key.Nsec is null)
                        writer.WriteNull("nsec");
                    else
                        writer.WriteString("nsec", key.Nsec);
                    writer.WriteNumber("in_store", key.InStore);
                    writer.WriteNumber("created_at", key.CreatedAt);
                    writer.WriteEndObject();
                    break;
                case HeldRoster held:
                    writer.WriteStartObject();
                    writer.WriteString("body", held.Body);
                    writer.WriteString("intent", held.Intent);
                    writer.WriteEndObject();
                    break;
                default:
                    throw new InvalidOperationException(value.GetType().Name);
            }
        }
        return Encoding.UTF8.GetString(stream.ToArray());
    }

    private static string Compact(JsonElement element)
    {
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream))
            element.WriteTo(writer);
        return Encoding.UTF8.GetString(stream.ToArray());
    }

    private static Dictionary<string, string> Dump(
        SqliteConnection connection,
        string maskPattern,
        string maskReplacement
    )
    {
        List<string> names = [];
        using (var list = connection.CreateCommand())
        {
            list.CommandText =
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name";
            using var reader = list.ExecuteReader();
            while (reader.Read())
                names.Add(reader.GetString(0));
        }
        Dictionary<string, string> tables = [];
        foreach (var table in names)
        {
            using var stream = new MemoryStream();
            using (var writer = new Utf8JsonWriter(stream))
            {
                writer.WriteStartArray();
                using var command = connection.CreateCommand();
                command.CommandText = $"SELECT * FROM \"{table}\" ORDER BY rowid";
                using var reader = command.ExecuteReader();
                while (reader.Read())
                {
                    writer.WriteStartObject();
                    for (var i = 0; i < reader.FieldCount; i++)
                    {
                        var column = reader.GetName(i);
                        if (reader.IsDBNull(i))
                            writer.WriteNull(column);
                        else if (reader.GetValue(i) is long number)
                            writer.WriteNumber(column, number);
                        else
                        {
                            var text = reader.GetString(i);
                            writer.WriteString(
                                column,
                                table == "messages" && column == "id"
                                    ? Regex.Replace(text, maskPattern, maskReplacement)
                                    : text
                            );
                        }
                    }
                    writer.WriteEndObject();
                }
                writer.WriteEndArray();
            }
            tables[table] = Encoding.UTF8.GetString(stream.ToArray());
        }
        return tables;
    }
}

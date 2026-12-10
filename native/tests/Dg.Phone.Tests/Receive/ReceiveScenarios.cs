using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Receive;

internal static class ReceiveScenarios
{
    public const string File = "receive/listener.json";

    private static readonly string[] LoggedPrefixes = ["phone: dropped", "phone: held group"];

    public static TheoryData<string> WithoutRoster()
    {
        var names = new TheoryData<string>();
        using var document = PhoneFixtures.Load(File);
        foreach (var scenario in document.RootElement.GetProperty("scenarios").EnumerateArray())
        {
            if (scenario.GetProperty("setup").GetProperty("roster").ValueKind == JsonValueKind.Null)
                names.Add(scenario.Text("name"));
        }
        return names;
    }

    public static Dictionary<string, (Person Person, string Name)> Parties(JsonElement scenario) =>
        scenario
            .GetProperty("parties")
            .EnumerateObject()
            .ToDictionary(
                party => party.Name,
                party => (Person: Person.Of(party.Value.Bytes("secret")), Name: party.Name)
            );

    public static List<NostrEvent> Wraps(JsonElement scenario)
    {
        List<NostrEvent> wraps = [];
        foreach (var item in scenario.GetProperty("events").EnumerateArray())
            wraps.Add(
                NostrJson.TryParse(item.Text("wrapJson"), out var parsed)
                    ? parsed
                    : throw new Xunit.Sdk.XunitException($"not an event: {item.Text("name")}")
            );
        return wraps;
    }

    public static List<string> Logged(IEnumerable<string> lines) =>
        [.. lines.Where(line => LoggedPrefixes.Any(line.StartsWith))];

    public static JsonObject ExpectedTables(JsonElement expected, bool settings)
    {
        var tables = JsonNode.Parse(expected.GetProperty("tables").GetRawText())!.AsObject();
        return Shape(tables, settings);
    }

    public static JsonObject ActualTables(PhoneDb db, bool settings)
    {
        return Shape(TableDump.Fixture(db), settings);
    }

    private static JsonObject Shape(JsonObject tables, bool settings)
    {
        if (!settings)
        {
            tables.Remove("settings");
            return tables;
        }
        if (tables["settings"] is JsonArray rows)
        {
            for (var i = rows.Count - 1; i >= 0; i--)
            {
                if (rows[i]!["key"]!.GetValue<string>() == "admission_epoch")
                    rows.RemoveAt(i);
            }
        }
        return tables;
    }

    public static void AssertSame(string expected, string actual) =>
        Assert.Equal(
            JsonNode.Parse(expected)!.ToJsonString(),
            JsonNode.Parse(actual)!.ToJsonString()
        );

    public static void Seed(PhoneDb db, string relay, long now, Person me, JsonElement setup, Person alice)
    {
        foreach (var key in setup.GetProperty("keys").EnumerateArray())
            PhoneDbHarness.SeedKey(db, key.GetString()!);
        if (setup.GetProperty("roster").ValueKind == JsonValueKind.Null)
            db.SetJson("roster", "false");
        db.SetJson("files", setup.GetProperty("files").GetBoolean() ? "true" : "false");
        foreach (var contact in setup.GetProperty("contacts").EnumerateArray())
            PhoneStore.AddContact(
                db,
                new ContactRecord(
                    contact.Text("npub"),
                    contact.Text("handle"),
                    [relay],
                    contact.Text("keyId"),
                    now,
                    contact.Text("via"),
                    null,
                    null,
                    null
                )
            );
        foreach (var invite in setup.GetProperty("invites").EnumerateArray())
            PhoneDbHarness.Seed(
                db,
                "INSERT INTO invites (secret, expires_at, as_name, name, key_id, relays) VALUES ($s, $at, 'dg', $name, 'default', $relays)",
                ("$s", invite.Text("secret")),
                ("$at", invite.GetProperty("expiresAt").GetInt64()),
                (
                    "$name",
                    invite.GetProperty("name").ValueKind == JsonValueKind.Null
                        ? null
                        : invite.Text("name")
                ),
                ("$relays", invite.GetProperty("relays").GetRawText())
            );
        for (var index = 0; index < setup.GetProperty("pendingImages").GetInt32(); index++)
        {
            db.AddMessage(
                new MessageWrite(
                    $"pending-{index}",
                    "in",
                    now - 1000,
                    alice.Npub,
                    alice.Npub,
                    "[image pending]",
                    0
                )
            );
            db.AddImageFetch(
                new ImageFetchWrite(
                    $"pending-{index}",
                    alice.Pub,
                    "default",
                    new string('a', 64),
                    new string('b', 64),
                    100,
                    new string('c', 64),
                    new string('d', 24),
                    now + 10_000,
                    now + 20_000
                )
            );
        }
        foreach (var message in setup.GetProperty("outgoing").EnumerateArray())
            db.AddMessage(
                new MessageWrite(
                    message.Text("id"),
                    "out",
                    message.GetProperty("ts").GetInt64(),
                    me.Npub,
                    message.Text("to"),
                    "out",
                    0
                )
            );
    }

    public static JsonArray SendsOf(
        IEnumerable<NostrEvent> sent,
        Dictionary<string, (Person Person, string Name)> parties
    )
    {
        SortedDictionary<
            string,
            (string To, int Kind, bool Busy, List<string> Ids, string? Intent, List<string> Bodies)
        > grouped = new(StringComparer.Ordinal);
        foreach (var wrap in sent)
        {
            var to = wrap.Tags.First(tag => tag[0] == "p")[1];
            var recipient = parties.Values.FirstOrDefault(party => party.Person.Pub == to);
            if (recipient.Person is null)
                continue;
            var opened = Nip59.Unwrap(wrap, [recipient.Person.Key()]).Rumor;
            if (
                opened is null
                || opened.Kind == NostrKinds.FileRequest
                || (
                    opened.Kind == NostrKinds.Presence
                    && !opened.Tags.Any(tag => tag[0] == NostrTags.Ack)
                )
            )
                continue;
            var busy = opened.Tags.Any(tag => tag[0] == NostrTags.Busy && tag[1] == "1");
            var intent =
                opened.Kind == NostrKinds.Roster
                    ? opened.Tags.FirstOrDefault(tag => tag[0] == RosterDocument.IntentTag)?[1]
                    : null;
            var key = $"{recipient.Name}|{opened.Kind}|{busy}|{intent}";
            if (!grouped.TryGetValue(key, out var entry))
                entry = (recipient.Name, opened.Kind, busy, [], intent, []);
            entry.Ids.AddRange(opened.Tags.Where(tag => tag[0] == "e").Select(tag => tag[1]));
            if (intent is not null)
                entry.Bodies.Add(
                    opened.Tags.FirstOrDefault(tag => tag[0] == RosterDocument.BodyTag)?[1] ?? ""
                );
            grouped[key] = entry;
        }
        JsonArray result = [];
        foreach (
            var entry in grouped.Values.OrderBy(
                e => $"{e.To}{e.Kind}{e.Busy.ToString().ToLowerInvariant()}{e.Intent}",
                StringComparer.Ordinal
            )
        )
        {
            JsonArray ids = [];
            foreach (var id in entry.Ids.Order(StringComparer.Ordinal))
                ids.Add((JsonNode?)JsonValue.Create(id));
            var send = new JsonObject
            {
                ["to"] = entry.To,
                ["kind"] = entry.Kind,
                ["busy"] = entry.Busy,
                ["ids"] = ids,
            };
            if (entry.Intent is not null)
            {
                JsonArray bodies = [];
                foreach (var body in entry.Bodies.Order(StringComparer.Ordinal))
                    bodies.Add((JsonNode?)JsonValue.Create(body));
                send["intent"] = entry.Intent;
                send["bodies"] = bodies;
            }
            result.Add((JsonNode?)send);
        }
        return result;
    }
}

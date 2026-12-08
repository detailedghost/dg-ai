using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Receive;

public sealed class ReceiveParityTests
{
    private const string File = "receive/listener.json";

    public static TheoryData<string> Scenarios => PhoneFixtures.RowNames(File, "scenarios");

    private static readonly string[] LoggedPrefixes = ["phone: dropped", "phone: held group"];

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task Pipeline_FixtureEvents_WritesTheSameRowsLogsAndReceiptsAsTheBun(string name)
    {
        var scenario = PhoneFixtures.Row(File, "scenarios", name);
        var me = Person.Of(scenario.Bytes("me"));
        var parties = scenario
            .GetProperty("parties")
            .EnumerateObject()
            .ToDictionary(
                party => party.Name,
                party => (Person: Person.Of(party.Value.Bytes("secret")), Name: party.Name)
            );
        using var rig = new ReceiveRig(me: me, relay: scenario.Text("relay"));
        Seed(rig, scenario.GetProperty("setup"), parties["alice"].Person);
        var epochBefore = PhoneStore.ReadAdmissionEpoch(rig.Db);
        List<NostrEvent> wraps = [];
        foreach (var item in scenario.GetProperty("events").EnumerateArray())
            wraps.Add(
                NostrJson.TryParse(item.Text("wrapJson"), out var parsed)
                    ? parsed
                    : throw new Xunit.Sdk.XunitException($"not an event: {item.Text("name")}")
            );

        if (scenario.Text("mode") == "catchUp")
            rig.CatchUp(wraps.ToArray());
        else
            foreach (var wrap in wraps)
                rig.Live(wrap);
        await rig.SettleAsync();

        var expected = scenario.GetProperty("expected");
        AssertSame(
            expected.GetProperty("tables").GetRawText(),
            TableDump.Fixture(rig.Db).ToJsonString()
        );
        Assert.Equal(
            expected.GetProperty("epochDelta").GetInt64(),
            PhoneStore.ReadAdmissionEpoch(rig.Db) - epochBefore
        );
        Assert.Equal(
            expected
                .GetProperty("logs")
                .EnumerateArray()
                .Select(line => line.GetString()!)
                .ToList(),
            rig.Logs.Where(line => LoggedPrefixes.Any(line.StartsWith)).ToList()
        );
        AssertSame(
            expected.GetProperty("sends").GetRawText(),
            SendsOf(rig, parties).ToJsonString()
        );
    }

    private static void AssertSame(string expected, string actual) =>
        Assert.Equal(
            JsonNode.Parse(expected)!.ToJsonString(),
            JsonNode.Parse(actual)!.ToJsonString()
        );

    private static void Seed(ReceiveRig rig, JsonElement setup, Person alice)
    {
        foreach (var key in setup.GetProperty("keys").EnumerateArray())
            PhoneDbHarness.SeedKey(rig.Db, key.GetString()!);
        rig.Db.SetJson("roster", "false");
        rig.Db.SetJson("files", setup.GetProperty("files").GetBoolean() ? "true" : "false");
        foreach (var contact in setup.GetProperty("contacts").EnumerateArray())
            PhoneStore.AddContact(
                rig.Db,
                new ContactRecord(
                    contact.Text("npub"),
                    contact.Text("handle"),
                    [rig.Relay],
                    contact.Text("keyId"),
                    rig.Now,
                    contact.Text("via"),
                    null,
                    null,
                    null
                )
            );
        foreach (var invite in setup.GetProperty("invites").EnumerateArray())
            PhoneDbHarness.Seed(
                rig.Db,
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
            rig.Db.AddMessage(
                new MessageWrite(
                    $"pending-{index}",
                    "in",
                    rig.Now - 1000,
                    alice.Npub,
                    alice.Npub,
                    "[image pending]",
                    0
                )
            );
            rig.Db.AddImageFetch(
                new ImageFetchWrite(
                    $"pending-{index}",
                    alice.Pub,
                    "default",
                    new string('a', 64),
                    new string('b', 64),
                    100,
                    new string('c', 64),
                    new string('d', 24),
                    rig.Now + 10_000,
                    rig.Now + 20_000
                )
            );
        }
        foreach (var message in setup.GetProperty("outgoing").EnumerateArray())
            rig.Db.AddMessage(
                new MessageWrite(
                    message.Text("id"),
                    "out",
                    message.GetProperty("ts").GetInt64(),
                    rig.Me.Npub,
                    message.Text("to"),
                    "out",
                    0
                )
            );
    }

    private static JsonArray SendsOf(
        ReceiveRig rig,
        Dictionary<string, (Person Person, string Name)> parties
    )
    {
        SortedDictionary<string, (string To, int Kind, bool Busy, List<string> Ids)> grouped = new(
            StringComparer.Ordinal
        );
        foreach (var wrap in rig.Pool.Events)
        {
            var to = wrap.Tags.First(tag => tag[0] == "p")[1];
            var recipient = parties.Values.FirstOrDefault(party => party.Person.Pub == to);
            if (recipient.Person is null)
                continue;
            var opened = Nip59.Unwrap(wrap, [recipient.Person.Key()]).Rumor;
            if (
                opened is null
                || (
                    opened.Kind == NostrKinds.Presence
                    && !opened.Tags.Any(tag => tag[0] == NostrTags.Ack)
                )
            )
                continue;
            var busy = opened.Tags.Any(tag => tag[0] == NostrTags.Busy && tag[1] == "1");
            var key = $"{recipient.Name}|{opened.Kind}|{busy}";
            if (!grouped.TryGetValue(key, out var entry))
                entry = (recipient.Name, opened.Kind, busy, []);
            entry.Ids.AddRange(opened.Tags.Where(tag => tag[0] == "e").Select(tag => tag[1]));
            grouped[key] = entry;
        }
        JsonArray result = [];
        foreach (
            var entry in grouped.Values.OrderBy(
                e => $"{e.To}{e.Kind}{e.Busy.ToString().ToLowerInvariant()}",
                StringComparer.Ordinal
            )
        )
        {
            JsonArray ids = [];
            foreach (var id in entry.Ids.Order(StringComparer.Ordinal))
                ids.Add((JsonNode?)JsonValue.Create(id));
            result.Add(
                (JsonNode?)
                    new JsonObject
                    {
                        ["to"] = entry.To,
                        ["kind"] = entry.Kind,
                        ["busy"] = entry.Busy,
                        ["ids"] = ids,
                    }
            );
        }
        return result;
    }
}

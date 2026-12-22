using System.Security.Cryptography;
using System.Text.Json;
using Dg.Phone.Crypto;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Send;
using Dg.Phone.Send.Routes;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Send;

public sealed class SayParityTests
{
    private sealed class FixedClock(long seconds) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => DateTimeOffset.FromUnixTimeSeconds(seconds);
    }

    public static TheoryData<int> Scenarios => SendFixtures.Indexes(SendFixtures.Say, "rows");

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task RelayRoute_BunScenario_UsesTheBunRelaySetsAndGivesTheBunReports(int index)
    {
        var scenario = SendFixtures.At(SendFixtures.Say, index, "rows");
        var setup = scenario.GetProperty("setup");
        var result = scenario.GetProperty("result");
        var sends = result.GetProperty("sends").EnumerateArray().ToList();
        if (sends.Count == 0)
        {
            Assert.Equal(0, result.GetProperty("lookups").GetArrayLength());
            return;
        }
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();
        var own = SendFixtures.Strings(setup.GetProperty("ownRelays"));
        var selfPub = Pub(setup.Text("selfSecret"));
        foreach (var contact in setup.GetProperty("contacts").EnumerateArray())
        {
            foreach (var cache in Cache(setup, contact.Text("handle")))
                db.WriteInboxRelayCache(Pub(contact.Text("secret")), cache.Relays, cache.At);
        }
        var pool = new ScriptedPool(TimeProvider.System);
        foreach (var value in setup.GetProperty("inboxEvents").EnumerateArray())
            pool.Events.Add(SendFixtures.Event(value));
        if (setup.GetProperty("hangLookup").GetBoolean())
            pool.QueryMode = "hang";
        if (setup.GetProperty("accepting").ValueKind == JsonValueKind.Array)
        {
            var accepting = SendFixtures.Strings(setup.GetProperty("accepting"));
            pool.Accepts = accepting.Contains;
        }
        var route = new RelayRoute(pool, db, () => own, new FixedClock(setup.GetProperty("now").GetInt64()));
        var sentIds = new Dictionary<string, string>();
        var reports = new Dictionary<string, Dictionary<string, object>>();

        foreach (var send in sends)
        {
            var to = send.Text("to");
            var handle = to == selfPub ? null : Handle(setup, to);
            var card = handle is null ? own : SendFixtures.Strings(handle.Value.GetProperty("relays"));
            var id = SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(to)).Select(b => b.ToString("x2")).Aggregate("", string.Concat);
            sentIds[to] = id;
            var outcome = await route.TrySendAsync(
                new WrapRequest(Dummy(id), Nip19.EncodeNpub(Convert.FromHexString(to)), card, true),
                TestContext.Current.CancellationToken
            );

            Assert.Equal(SendFixtures.Strings(send.GetProperty("relays")), outcome!.Report.Results.Select(r => r.Relay));
            Assert.Equal(RouteVia.Relay, outcome.Via);
            AssertReport(scenario, to, outcome.Report);
        }

        Assert.Equal(
            result.GetProperty("lookups").EnumerateArray().Select(l => string.Join(",", SendFixtures.Strings(l.GetProperty("relays")))).Order(StringComparer.Ordinal),
            pool.Queries.Select(q => string.Join(",", q)).Order(StringComparer.Ordinal)
        );
        AssertCache(result.GetProperty("inboxRelays"), db.GetJson("inbox_relays"));
    }

    private static IEnumerable<(IReadOnlyList<string> Relays, long At)> Cache(JsonElement setup, string handle)
    {
        if (setup.GetProperty("cache").ValueKind != JsonValueKind.Object || !setup.GetProperty("cache").TryGetProperty(handle, out var entry))
            yield break;
        yield return (SendFixtures.Strings(entry.GetProperty("relays")), entry.GetProperty("at").GetInt64());
    }

    private static JsonElement? Handle(JsonElement setup, string pub)
    {
        foreach (var contact in setup.GetProperty("contacts").EnumerateArray())
        {
            if (Pub(contact.Text("secret")) == pub)
                return contact;
        }
        throw new InvalidOperationException($"no contact for {pub}");
    }

    private static string Pub(string secret) =>
        Convert.ToHexStringLower(Schnorr.GetPublicKey(Convert.FromHexString(secret)));

    private static NostrEvent Dummy(string id) =>
        new()
        {
            Id = id,
            Pubkey = new string('0', 64),
            CreatedAt = 1,
            Kind = 1059,
            Tags = [],
            Content = "",
        };

    private static void AssertReport(JsonElement scenario, string to, PublishReport report)
    {
        var result = scenario.GetProperty("result");
        var npub = Nip19.EncodeNpub(Convert.FromHexString(to));
        JsonElement? expected = null;
        foreach (var line in result.GetProperty("stdout").EnumerateArray())
        {
            if (line.TryGetProperty("members", out var members))
                expected = members.EnumerateArray().Single(m => m.Text("npub") == npub);
            else if (line.TryGetProperty("relays_ok", out _))
                expected = line;
        }
        if (expected is not { } item)
        {
            Assert.Empty(report.Ok);
            Assert.Empty(report.Unconfirmed);
            Assert.False(report.ShouldSaveOutgoing);
            var detail = string.Join("; ", report.Failed.Select(f => $"{f.Relay}: {f.Reason}"));
            Assert.Equal($"no relay accepted the message: {detail}", result.GetProperty("error").Text("message"));
            return;
        }
        Assert.Equal(SendFixtures.Strings(item.GetProperty("relays_ok")), report.Ok);
        Assert.Equal(SendFixtures.Strings(item.GetProperty("relays_unconfirmed")), report.Unconfirmed);
        Assert.Equal(
            item.GetProperty("relays_failed").EnumerateArray().Select(f => (f.Text("relay"), f.Text("reason"))),
            report.Failed.Select(f => (f.Relay, f.Reason))
        );
    }

    private static void AssertCache(JsonElement expected, string? actual)
    {
        if (expected.ValueKind == JsonValueKind.Null)
        {
            Assert.Null(actual);
            return;
        }
        using var parsed = JsonDocument.Parse(expected.GetString()!);
        using var found = JsonDocument.Parse(actual!);
        var want = parsed.RootElement.EnumerateObject().ToDictionary(p => p.Name, p => p.Value.GetRawText());
        var have = found.RootElement.EnumerateObject().ToDictionary(p => p.Name, p => p.Value.GetRawText());
        Assert.Equal(want, have);
    }
}

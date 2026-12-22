using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Phone.Crypto;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Send.Text;

public sealed class TextFixtureReplayTests
{
    private const string WrapMask = "<wrap-id>";

    public static TheoryData<int> Scenarios => SendFixtures.Indexes(SendFixtures.Say, "rows");

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task Run_BunScenario_GivesTheBunStdoutPlusViaTheBunExitAndTheBunRow(int index)
    {
        var scenario = SendFixtures.At(SendFixtures.Say, index, "rows");
        var setup = scenario.GetProperty("setup");
        var result = scenario.GetProperty("result");
        var selfSecret = Convert.FromHexString(setup.Text("selfSecret"));
        using var rig = new TextRig(selfSecret);
        rig.SetRelays([.. SendFixtures.Strings(setup.GetProperty("ownRelays"))]);
        var pool = new ScriptedPool(TimeProvider.System);
        List<string> members = [];
        foreach (var contact in setup.GetProperty("contacts").EnumerateArray())
        {
            var secret = Convert.FromHexString(contact.Text("secret"));
            var npub = rig.AddContact(contact.Text("handle"), secret, [.. SendFixtures.Strings(contact.GetProperty("relays"))]);
            members.Add(npub);
            if (setup.GetProperty("cache").ValueKind == JsonValueKind.Object && setup.GetProperty("cache").TryGetProperty(contact.Text("handle"), out var cache))
            {
                rig.Db.WriteInboxRelayCache(
                    Convert.ToHexStringLower(Schnorr.GetPublicKey(secret)),
                    SendFixtures.Strings(cache.GetProperty("relays")),
                    cache.GetProperty("at").GetInt64()
                );
            }
        }
        if (setup.GetProperty("group").ValueKind == JsonValueKind.Object)
        {
            var group = setup.GetProperty("group");
            var named = SendFixtures.Strings(group.GetProperty("members"));
            var npubs = rig.Db.ListContacts().Where(c => named.Contains(c.Handle)).Select(c => c.Npub);
            rig.AddGroup(group.Text("handle"), group.TryGetProperty("subject", out var subject) ? subject.GetString()! : "", [.. npubs]);
        }
        foreach (var value in setup.GetProperty("inboxEvents").EnumerateArray())
            pool.Events.Add(SendFixtures.Event(value));
        if (setup.GetProperty("hangLookup").GetBoolean())
            pool.QueryMode = "hang";
        if (setup.GetProperty("accepting").ValueKind == JsonValueKind.Array)
            pool.Accepts = SendFixtures.Strings(setup.GetProperty("accepting")).Contains;
        var say = setup.GetProperty("say");
        string[] argv = say.TryGetProperty("as", out var asValue) && asValue.ValueKind == JsonValueKind.String
            ? ["--as", asValue.GetString()!, say.Text("target"), say.Text("text")]
            : [say.Text("target"), say.Text("text")];

        var run = await rig.RunAsync(rig.Seams(pool), argv);

        var expectedError = result.GetProperty("error");
        Assert.Equal(expectedError.ValueKind == JsonValueKind.Null ? 0 : expectedError.GetProperty("exitCode").GetInt32(), run.Exit);
        if (expectedError.ValueKind == JsonValueKind.Null)
            Assert.Equal("", run.Stderr);
        else
            Assert.Equal($"dg agent: {expectedError.Text("message")}\n", run.Stderr);
        var wrapIds = pool.Published.Select(p => p.Id).Distinct().ToList();
        var lines = run.Stdout.Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(line => Mask(line, wrapIds)).ToList();
        var expected = result.GetProperty("stdout").EnumerateArray().Select(line => Compact(line.GetRawText())).ToList();
        Assert.Equal(expected.Count, lines.Count);
        for (var i = 0; i < lines.Count; i++)
            Assert.Equal(expected[i], StripVia(lines[i]));
        foreach (var line in lines)
            AssertVia(JsonNode.Parse(line)!.AsObject());
        var rows = rig.Rows().Select(row => Mask(row, wrapIds)).ToList();
        Assert.Equal(result.GetProperty("rows").EnumerateArray().Select(r => Row(r.GetRawText())).ToList(), rows.Select(Row).ToList());
        Assert.Equal(result.GetProperty("lookups").GetArrayLength(), pool.Queries.Count);
    }

    private static string Mask(string text, IEnumerable<string> ids) =>
        ids.Aggregate(text, (current, id) => current.Replace(id, WrapMask, StringComparison.Ordinal));

    private static string Compact(string json) => JsonNode.Parse(json)!.ToJsonString(new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping });

    private static string Row(string json)
    {
        var node = JsonNode.Parse(json)!.AsObject();
        if (node["thread_id"] is not null)
            node["thread_id"] = "<thread>";
        return Compact(node.ToJsonString());
    }

    private static string StripVia(string line)
    {
        var node = JsonNode.Parse(line)!.AsObject();
        node.Remove("via");
        if (node["members"] is JsonArray members)
        {
            foreach (var member in members)
                member!.AsObject().Remove("via");
        }
        return Compact(node.ToJsonString());
    }

    private static void AssertVia(JsonObject line)
    {
        if (line["members"] is JsonArray members)
        {
            Assert.All(members, member => Assert.Equal("relay", member!["via"]?.GetValue<string>()));
            return;
        }
        Assert.Equal("relay", line["via"]!.GetValue<string>());
    }
}

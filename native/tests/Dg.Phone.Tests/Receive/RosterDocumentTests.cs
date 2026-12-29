using System.Text.Json;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;

namespace Dg.Phone.Tests.Receive;

public sealed class RosterDocumentTests
{
    private static RosterAgent Agent(string handle, string? runtime) =>
        new(handle, Person.New().Npub, runtime);

    private static string Body(object[] agents) =>
        "{\"v\":1,\"agents\":[" + string.Join(',', agents.Select(a => a.ToString())) + "]}";

    private static string Entry(string handle, string npub, string? runtime = null) =>
        runtime is null
            ? $"{{\"handle\":\"{handle}\",\"npub\":\"{npub}\"}}"
            : $"{{\"handle\":\"{handle}\",\"npub\":\"{npub}\",\"runtime\":{runtime}}}";

    [Fact]
    public void Parse_ValidEntryAmongBadOnes_KeepsTheValidAndDropsTheRest()
    {
        var good = Agent("kit", "claude");
        var ada = Person.New().Npub;
        var raw =
            $"{{\"v\":1,\"note\":\"ignored\",\"agents\":["
            + Entry(good.Handle, good.Npub, "\"claude\"")
            + ","
            + Entry("Bad", good.Npub)
            + ","
            + Entry("merc", "nope", "\"nope\"")
            + ","
            + Entry(good.Handle, good.Npub, "\"claude\"")
            + ","
            + Entry("ada", ada, "3")
            + "]}";

        var parsed = RosterDocument.Parse(raw);

        Assert.Equal([good, new RosterAgent("ada", ada, null)], parsed);
    }

    [Fact]
    public void Parse_UppercaseNpub_IsStoredInTheLowercaseCanonicalForm()
    {
        var npub = Person.New().Npub;

        var parsed = RosterDocument.Parse(Body([Entry("kit", npub.ToUpperInvariant())]));

        Assert.Equal([new RosterAgent("kit", npub, null)], parsed);
    }

    [Theory]
    [InlineData("{\"v\":2,\"agents\":[]}")]
    [InlineData("{\"agents\":[]}")]
    [InlineData("[]")]
    [InlineData("not json")]
    [InlineData("{\"v\":\"1\",\"agents\":[]}")]
    [InlineData("{\"v\":1,\"agents\":{}}")]
    public void Parse_UnknownVersionOrNotADocument_IsRefused(string raw) =>
        Assert.Null(RosterDocument.Parse(raw));

    [Fact]
    public void Parse_ListOverTheHardCap_IsRefusedAndOverTheLimitIsTrimmed()
    {
        var huge = Enumerable
            .Range(0, RosterDocument.HardCap + 1)
            .Select(index => Entry($"a{index}", Person.New().Npub))
            .ToArray();
        var wide = Enumerable
            .Range(0, RosterDocument.Limit + 2)
            .Select(index => Entry($"b{index}", Person.New().Npub))
            .ToArray();

        Assert.Null(RosterDocument.Parse($"{{\"v\":1,\"agents\":[{string.Join(',', huge)}]}}"));
        Assert.Equal(
            RosterDocument.Limit,
            RosterDocument.Parse($"{{\"v\":1,\"agents\":[{string.Join(',', wide)}]}}")!.Count
        );
    }

    [Fact]
    public void Parse_BodyOverEightKilobytes_IsRefused() =>
        Assert.Null(
            RosterDocument.Parse($"{{\"v\":1,\"agents\":[],\"pad\":\"{new string('x', 8200)}\"}}")
        );

    [Fact]
    public void Parse_VersionWrittenAsOnePointZero_IsAccepted() =>
        Assert.Empty(RosterDocument.Parse("{\"v\":1.0,\"agents\":[]}")!);

    [Fact]
    public void Parse_DuplicateKeysInTheDocument_LetTheLastOneWin()
    {
        var npub = Person.New().Npub;

        var parsed = RosterDocument.Parse(
            $"{{\"v\":2,\"v\":1,\"agents\":[],\"agents\":[{{\"handle\":\"old\",\"handle\":\"kit\",\"npub\":\"{npub}\"}}]}}"
        );

        Assert.Equal([new RosterAgent("kit", npub, null)], parsed);
    }

    [Fact]
    public void LegacyPeerDisposition_RosterKindIsIgnoredAndChatStillFlows()
    {
        Assert.Equal("ignore", RosterDocument.LegacyPeerDisposition(NostrKinds.Roster));
        Assert.Equal("chat", RosterDocument.LegacyPeerDisposition(NostrKinds.Chat));
        Assert.Equal("chat", RosterDocument.LegacyPeerDisposition(NostrKinds.FileMessage));
        foreach (var kind in RosterDocument.LegacyControlKinds)
            Assert.Equal("control", RosterDocument.LegacyPeerDisposition(kind));
        foreach (var kind in RosterDocument.LegacyChatKinds)
            Assert.NotEqual("ignore", RosterDocument.LegacyPeerDisposition(kind));
        Assert.DoesNotContain(NostrKinds.Roster, RosterDocument.LegacyControlKinds);
    }

    [Fact]
    public void Hash_AgentAddedChangesItAndOrderDoesNot()
    {
        var kit = Agent("kit", "claude");
        var merc = Agent("merc", "codex");

        Assert.Equal(RosterDocument.Hash([merc, kit]), RosterDocument.Hash([kit, merc]));
        Assert.NotEqual(RosterDocument.Hash([kit]), RosterDocument.Hash([kit, merc]));
    }

    [Fact]
    public void Serialize_SortsAgentsAndKeepsTheKeyOrderOfTheBun()
    {
        var npubA = Person.New().Npub;
        var npubB = Person.New().Npub;

        var text = RosterDocument.Serialize([
            new RosterAgent("merc", npubB, "grok"),
            new RosterAgent("kit-2", npubA, null),
        ]);

        Assert.Equal(
            $"{{\"v\":1,\"agents\":[{{\"handle\":\"kit-2\",\"npub\":\"{npubA}\"}},{{\"handle\":\"merc\",\"npub\":\"{npubB}\",\"runtime\":\"grok\"}}]}}",
            text
        );
        using var _ = JsonDocument.Parse(text);
    }

    [Fact]
    public void FromControl_IntentAndBody_AreReadFromTheFirstMatchingTags()
    {
        var kit = Agent("kit", "claude");
        var control = RosterWraps.Control(
            Person.New(),
            "update",
            RosterDocument.Serialize([kit]),
            5
        );

        var parsed = RosterDocument.FromControl(control);

        Assert.Equal(RosterIntent.Update, parsed!.Intent);
        Assert.Equal([kit], parsed.Agents);
        Assert.Null(RosterDocument.FromControl(control with { Kind = NostrKinds.Chat }));
        Assert.Null(
            RosterDocument.FromControl(
                control with
                {
                    Tags =
                    [
                        [RosterDocument.IntentTag, "nope"],
                        control.Tags[1],
                    ],
                }
            )
        );
        Assert.Null(RosterDocument.FromControl(control with { Tags = [control.Tags[0]] }));
    }
}

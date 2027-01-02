using System.Text.Json;
using Dg.Phone.Receive;

namespace Dg.Phone.Tests.Receive;

public sealed class ReceiveRulesFixtureTests
{
    private const string File = "receive/rules.json";

    private static JsonElement Section(string name)
    {
        using var document = PhoneFixtures.Load(File);
        return document.RootElement.GetProperty(name).Clone();
    }

    private static List<string> Strings(JsonElement array) =>
        [.. array.EnumerateArray().Select(item => item.GetString()!)];

    private static string? NullableText(JsonElement element, string property) =>
        element.GetProperty(property).ValueKind == JsonValueKind.Null
            ? null
            : element.GetProperty(property).GetString();

    private static List<IReadOnlyList<string>> Tags(JsonElement tags) =>
        [.. tags.EnumerateArray().Select(tag => (IReadOnlyList<string>)Strings(tag))];

    private static RosterAgent AgentOf(JsonElement element) =>
        new(
            element.Text("handle"),
            element.Text("npub"),
            element.TryGetProperty("runtime", out var runtime) ? runtime.GetString() : null
        );

    [Fact]
    public void PublishConfirm_EveryEnvAndSettingRow_ResolvesLikeTheBun()
    {
        var section = Section("publishConfirm");
        Assert.Equal(PublishConfirm.MinMs, section.GetProperty("minMs").GetInt64());
        Assert.Equal(PublishConfirm.MaxMs, section.GetProperty("maxMs").GetInt64());
        foreach (var row in section.GetProperty("rows").EnumerateArray())
        {
            var env = NullableText(row, "env");
            double? setting =
                row.GetProperty("setting").ValueKind == JsonValueKind.Null
                    ? null
                    : row.GetProperty("setting").GetDouble();

            Assert.True(
                row.GetProperty("result").GetInt64() == PublishConfirm.Resolve(env, setting),
                $"env {env ?? "<none>"} setting {setting?.ToString() ?? "<none>"}"
            );
        }
    }

    [Fact]
    public void Handles_EverySubject_SlugsLikeTheBunIncludingTheCaseMappedLetters()
    {
        var section = Section("handles");
        foreach (var row in section.EnumerateArray())
        {
            var subject = row.Text("subject");
            var roomId = string.Concat(Enumerable.Repeat("0123abcd", 8));

            Assert.True(row.Text("slug") == ThreadRules.SlugHandle(subject), $"slug of {subject}");
            Assert.True(
                row.Text("body") == ThreadRules.HandleBody(subject, roomId),
                $"body of {subject}"
            );
            Assert.Equal(row.Text("bodyNoSubject"), ThreadRules.HandleBody(null, roomId));
        }
    }

    [Fact]
    public void Limits_EveryCap_MatchesTheBun()
    {
        var limits = Section("limits");

        Assert.Equal(
            InboxPipeline.MaxPendingImages,
            limits.GetProperty("maxPendingImages").GetInt32()
        );
        Assert.Equal(
            InboxPipeline.MaxPendingImagesPerSender,
            limits.GetProperty("maxPendingImagesPerSender").GetInt32()
        );
        Assert.Equal(ThreadRules.MaxMembers, limits.GetProperty("maxThreadMembers").GetInt32());
        Assert.Equal(ThreadRules.HeldPerSender, limits.GetProperty("heldPerSender").GetInt32());
        Assert.Equal(ThreadRules.HeldTotal, limits.GetProperty("heldTotal").GetInt32());
        Assert.Equal(
            ThreadRules.FutureSkewSeconds,
            limits.GetProperty("futureSkewSeconds").GetInt64()
        );
        Assert.Equal(Presence.Fanout, limits.GetProperty("presenceFanout").GetInt32());
        Assert.Equal(Presence.OnlineGapSeconds, limits.GetProperty("onlineGapSeconds").GetInt64());
        Assert.Equal(
            Presence.ReceiptIdsPerRumor,
            limits.GetProperty("receiptIdsPerRumor").GetInt32()
        );
        Assert.Equal(Presence.ReceiptBacklog, limits.GetProperty("receiptBacklog").GetInt32());
        Assert.Equal(Presence.PingAnswerCap, limits.GetProperty("pingAnswerCap").GetInt32());
        Assert.Equal(Presence.BusyAnswerCap, limits.GetProperty("busyAnswerCap").GetInt32());
    }

    [Fact]
    public void BeatRelays_EveryRelaySet_KeepsTheAllowlistElseDropsNosLolLikeTheBun()
    {
        foreach (var row in Section("beatRelays").EnumerateArray())
        {
            var relays = Strings(row.GetProperty("relays"));

            Assert.True(
                Strings(row.GetProperty("result")).SequenceEqual(BeatRelays.Of(relays)),
                string.Join(' ', relays)
            );
        }
    }

    [Fact]
    public void Dedupe_EveryRow_PicksTheSameNumberedHandle()
    {
        foreach (var row in Section("dedupe").EnumerateArray())
        {
            var taken = Strings(row.GetProperty("taken"));

            Assert.Equal(
                row.Text("result"),
                ThreadRules.DedupeHandle(row.Text("body"), candidate => taken.Contains(candidate))
            );
        }
    }

    [Fact]
    public void RoomIds_EveryNpubSet_HashLikeTheBun()
    {
        foreach (var row in Section("roomIds").EnumerateArray())
            Assert.Equal(row.Text("id"), ThreadRules.RoomId(Strings(row.GetProperty("npubs"))));
    }

    [Fact]
    public void Tags_EveryTagSet_ReadsPubsSubjectAndThreadnessLikeTheBun()
    {
        foreach (var row in Section("tags").EnumerateArray())
        {
            var tags = Tags(row.GetProperty("tags"));
            var name = row.Text("name");

            Assert.True(
                Strings(row.GetProperty("pTagPubs")).SequenceEqual(ThreadRules.PTagPubs(tags)),
                name
            );
            Assert.True(
                row.GetProperty("invalidP").GetBoolean() == ThreadRules.HasInvalidPTag(tags),
                name
            );
            Assert.True(NullableText(row, "subject") == ThreadRules.Subject(tags), name);
            Assert.True(
                row.GetProperty("isThread").GetBoolean() == ThreadRules.IsThreadRumor(tags),
                name
            );
            Assert.True(
                Strings(row.GetProperty("participants"))
                    .SequenceEqual(ThreadRules.ParticipantPubs(row.Text("sender"), tags)),
                name
            );
        }
    }

    [Fact]
    public void HeldLogLine_ForARoom_MatchesTheBun()
    {
        var held = Section("held");

        Assert.Equal(held.Text("logLine").TrimEnd(), ThreadRules.HeldLogLine(held.Text("roomId")));
    }

    [Fact]
    public void PendingDrops_EveryRowSet_DropsTheSameIdsInTheSameOrder()
    {
        foreach (var row in Section("pendingDrops").EnumerateArray())
        {
            var rows = row.GetProperty("rows")
                .EnumerateArray()
                .Select(item => new PendingCapRow(
                    item.Text("rumorId"),
                    item.Text("sender"),
                    item.GetProperty("ts").GetInt64()
                ))
                .ToList();

            Assert.True(
                Strings(row.GetProperty("drop")).SequenceEqual(ThreadRules.PendingIdsToDrop(rows)),
                row.Text("name")
            );
        }
    }

    [Fact]
    public void RosterBodies_EveryRow_ParsesToTheSameAgentsOrIsRefused()
    {
        foreach (var row in Section("roster").GetProperty("bodies").EnumerateArray())
        {
            var parsed = RosterDocument.Parse(row.Text("raw"));
            var expected = row.GetProperty("agents");
            var name = row.Text("name");

            if (expected.ValueKind == JsonValueKind.Null)
            {
                Assert.True(parsed is null, name);
                continue;
            }
            Assert.True(parsed is not null, name);
            Assert.Equal(expected.EnumerateArray().Select(AgentOf).ToList(), parsed);
        }
    }

    [Fact]
    public void RosterHashes_EveryList_HashAndSerializeLikeTheBun()
    {
        foreach (var row in Section("roster").GetProperty("hashes").EnumerateArray())
        {
            var agents = row.GetProperty("agents").EnumerateArray().Select(AgentOf).ToList();

            Assert.Equal(row.Text("hash"), RosterDocument.Hash(agents));
            Assert.Equal(row.Text("document"), RosterDocument.Serialize(agents));
        }
    }

    [Fact]
    public void RosterFlush_EveryInput_PlansTheSameStateAndSends()
    {
        foreach (var row in Section("roster").GetProperty("flush").EnumerateArray())
        {
            var sent = row.GetProperty("sent")
                .EnumerateObject()
                .ToDictionary(item => item.Name, item => item.Value.GetString()!);
            var state = StateOf(row.GetProperty("state"));

            var plan = RosterFlush.Plan(
                new RosterFlushInput(
                    row.GetProperty("now").GetInt64(),
                    row.Text("hash"),
                    row.GetProperty("agentCount").GetInt32(),
                    Strings(row.GetProperty("peers")),
                    sent,
                    state
                )
            );

            var key = row.Text("key");
            Assert.True(StateOf(row.GetProperty("planState")) == plan.State, key);
            Assert.True(Strings(row.GetProperty("planSend")).SequenceEqual(plan.Send), key);
        }
    }

    private static PushState? StateOf(JsonElement element) =>
        element.ValueKind == JsonValueKind.Null
            ? null
            : new PushState(
                element.GetProperty("dirty").GetBoolean(),
                element.GetProperty("notBefore").GetInt64(),
                element.Text("hash"),
                element.GetProperty("since").GetInt64(),
                element.GetProperty("cursor").GetInt64()
            );

    [Fact]
    public void RosterNames_EveryDiscoverySet_RanksAndFiltersLikeTheBun()
    {
        foreach (var row in Section("roster").GetProperty("names").EnumerateArray())
        {
            var agents = row.GetProperty("agents")
                .EnumerateArray()
                .Select(item => new DiscoveredAgent(
                    item.Text("runtime"),
                    item.Text("name"),
                    item.Text("handle"),
                    item.GetProperty("current").GetBoolean(),
                    item.TryGetProperty("activeAt", out var at) ? at.GetInt64() : null
                ))
                .ToList();
            var now = row.GetProperty("now").GetInt64();
            var name = row.Text("name");

            var ranked = AgentNames.ForRoster(agents, row.GetProperty("limit").GetInt32(), now);

            Assert.Equal(
                row.GetProperty("result")
                    .EnumerateArray()
                    .Select(item => (item.Text("handle"), item.Text("runtime")))
                    .ToList(),
                ranked.Select(item => (item.Handle, item.Runtime)).ToList()
            );
            Assert.True(
                row.GetProperty("eligible")
                    .EnumerateArray()
                    .Select(flag => flag.GetBoolean())
                    .SequenceEqual(agents.Select(agent => AgentNames.RosterEligible(agent, now))),
                name
            );
        }
    }

    [Fact]
    public void PreferNewer_EveryRow_DecidesLikeTheBun()
    {
        foreach (var row in Section("roster").GetProperty("preferNewer").EnumerateArray())
        {
            var next = row.GetProperty("next");
            var prev = row.GetProperty("prev");

            Assert.Equal(
                row.GetProperty("wins").GetBoolean(),
                AgentNames.PreferNewer(
                    next.TryGetProperty("activeAt", out var nextAt) ? nextAt.GetInt64() : null,
                    next.GetProperty("index").GetInt32(),
                    prev.TryGetProperty("activeAt", out var prevAt) ? prevAt.GetInt64() : null,
                    prev.GetProperty("index").GetInt32()
                )
            );
        }
    }
}

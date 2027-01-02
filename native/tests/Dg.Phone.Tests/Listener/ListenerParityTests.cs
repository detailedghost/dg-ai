using System.Text.Json;
using Dg.Phone.Discovery;
using Dg.Phone.Listener;
using Dg.Phone.Receive;
using Dg.Phone.Store;
using Dg.Phone.Tests.Files;
using Dg.Phone.Tests.Receive;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Listener;

public sealed class ListenerParityTests
{
    private const string File = ReceiveScenarios.File;
    private const int QuietPolls = 8;

    public static TheoryData<string> Scenarios => PhoneFixtures.RowNames(File, "scenarios");

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task Listener_FixtureEvents_WritesTheSameRowsLogsAndReceiptsAsTheBunListener(string name)
    {
        var scenario = PhoneFixtures.Row(File, "scenarios", name);
        var me = Person.Of(scenario.Bytes("me"));
        var parties = ReceiveScenarios.Parties(scenario);
        var setup = scenario.GetProperty("setup");
        var roster = setup.GetProperty("roster");
        using var rig = new ListenerRig(
            roster: roster.ValueKind != JsonValueKind.Null,
            hook: false,
            vaultKeys: false,
            me: me,
            relay: scenario.Text("relay"),
            seedPeer: false
        );
        foreach (var key in setup.GetProperty("keys").EnumerateArray())
            rig.Keys.Set(key.GetString()!, Person.New().Secret);
        ReceiveScenarios.Seed(rig.Db, scenario.Text("relay"), ListenerRig.Start, me, setup, parties["alice"].Person);
        using var home = roster.ValueKind == JsonValueKind.Null ? null : SeedRoster(rig, roster);
        if (setup.GetProperty("files").GetBoolean())
            rig.Fake.Receive = FakeReceiveMode.Hang;
        var epochBefore = PhoneStore.ReadAdmissionEpoch(rig.Db);
        var wraps = ReceiveScenarios.Wraps(scenario);
        var incoming = wraps.Select(static wrap => wrap.Id!).ToHashSet(StringComparer.Ordinal);
        var catchUp = scenario.Text("mode") == "catchUp";
        if (catchUp)
            rig.Pool.Events.AddRange(wraps);

        var counted = new CountedDiscovery(rig.DiscoveryOverride ?? rig.Discovery);
        rig.DiscoveryOverride = counted;
        rig.Start_();
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);
        if (!catchUp)
        {
            foreach (var wrap in wraps)
            {
                rig.Pool.DeliverUnfiltered(wrap);
                await QuietAsync(rig, 3);
            }
        }
        await QuietAsync(rig, QuietPolls);
        for (var tick = 0; tick < (roster.ValueKind == JsonValueKind.Null ? 0 : roster.GetProperty("ticks").GetInt32()); tick++)
        {
            var looks = counted.Calls;
            rig.Time.Advance(ListenerOptions.KeyWatchInterval);
            await rig.WaitUntilAsync(() => counted.Calls > looks);
            await QuietAsync(rig, QuietPolls);
        }
        await rig.StopAsync();

        var expected = scenario.GetProperty("expected");
        ReceiveScenarios.AssertSame(
            ReceiveScenarios.ExpectedTables(expected, settings: true).ToJsonString(),
            ReceiveScenarios.ActualTables(rig.Db, settings: true).ToJsonString()
        );
        if (expected.TryGetProperty("rosterTables", out var rosterTables))
            ReceiveScenarios.AssertSame(rosterTables.GetRawText(), TableDump.Roster(rig.Db).ToJsonString());
        Assert.Equal(
            expected.GetProperty("epochDelta").GetInt64(),
            PhoneStore.ReadAdmissionEpoch(rig.Db) - epochBefore
        );
        Assert.Equal(
            string.Join('\n', expected.GetProperty("logs").EnumerateArray().Select(static line => line.GetString()!)),
            string.Join('\n', ReceiveScenarios.Logged(rig.Logs))
        );
        ReceiveScenarios.AssertSame(
            expected.GetProperty("sends").GetRawText(),
            ReceiveScenarios
                .SendsOf(rig.Pool.Events.Where(wrap => !incoming.Contains(wrap.Id!)), parties)
                .ToJsonString()
        );
    }

    private static TempHome SeedRoster(ListenerRig rig, JsonElement roster)
    {
        var home = new TempHome();
        Dictionary<string, string?> env = new(StringComparer.Ordinal);
        foreach (var agent in roster.GetProperty("agents").EnumerateArray())
        {
            var keyId = agent.Text("keyId");
            PhoneDbHarness.SeedKey(rig.Db, keyId, ListenerRig.Start);
            rig.Keys.Set(keyId, agent.Bytes("secret"));
            if (roster.GetProperty("seedIdentities").GetBoolean())
                rig.Db.PutIdentity(agent.Text("handle"), keyId, agent.Text("runtime"));
            var sessions = Path.Join(home.Path, ".claude", "sessions");
            Directory.CreateDirectory(sessions);
            var file = Path.Join(sessions, $"{agent.Text("sessionId")}.json");
            System.IO.File.WriteAllText(file, $$"""{"id":"{{agent.Text("sessionId")}}","name":"{{agent.Text("handle")}}"}""");
            System.IO.File.SetLastWriteTimeUtc(file, DateTimeOffset.FromUnixTimeSeconds(roster.GetProperty("now").GetInt64() - 60).UtcDateTime);
            env.TryAdd("CLAUDE_CODE_SESSION_ID", agent.Text("sessionId"));
        }
        rig.DiscoveryOverride = new AgentDiscovery(
            new AgentDiscoveryOptions
            {
                Env = env,
                Home = home.Path,
                SessionsDir = Path.Join(home.Path, "no-sessions"),
                DaemonDb = Path.Join(home.Path, "no-daemon.db"),
                Cwd = home.Path,
                Time = rig.Time,
            }
        );
        return home;
    }

    private sealed class TempHome : IDisposable
    {
        public string Path { get; } = Directory.CreateTempSubdirectory("dg-roster-home-").FullName;

        public void Dispose() => Directory.Delete(Path, recursive: true);
    }

    private static async Task QuietAsync(ListenerRig rig, int polls)
    {
        var last = "";
        var steady = 0;
        for (var tries = 0; steady < polls && tries < 750; tries++)
        {
            await Task.Delay(20, TestContext.Current.CancellationToken);
            var key = string.Concat(
                rig.Pool.Events.Count.ToString(System.Globalization.CultureInfo.InvariantCulture),
                TableDump.Fixture(rig.Db).ToJsonString(),
                TableDump.Roster(rig.Db).ToJsonString()
            );
            steady = key == last ? steady + 1 : 0;
            last = key;
        }
    }

    private sealed class CountedDiscovery(IAgentDiscovery inner) : IAgentDiscovery
    {
        private int _calls;

        public int Calls => Volatile.Read(ref _calls);

        public IReadOnlyList<DiscoveredAgent> Discover()
        {
            Interlocked.Increment(ref _calls);
            return inner.Discover();
        }
    }
}

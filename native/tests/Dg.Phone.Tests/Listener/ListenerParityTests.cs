using Dg.Phone.Store;
using Dg.Phone.Tests.Files;
using Dg.Phone.Tests.Receive;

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
        using var rig = new ListenerRig(
            hook: false,
            vaultKeys: false,
            me: me,
            relay: scenario.Text("relay"),
            seedPeer: false
        );
        foreach (var key in setup.GetProperty("keys").EnumerateArray())
            rig.Keys.Set(key.GetString()!, Person.New().Secret);
        ReceiveScenarios.Seed(rig.Db, scenario.Text("relay"), ListenerRig.Start, me, setup, parties["alice"].Person);
        if (setup.GetProperty("files").GetBoolean())
            rig.Fake.Receive = FakeReceiveMode.Hang;
        var epochBefore = PhoneStore.ReadAdmissionEpoch(rig.Db);
        var wraps = ReceiveScenarios.Wraps(scenario);
        var incoming = wraps.Select(static wrap => wrap.Id!).ToHashSet(StringComparer.Ordinal);
        var catchUp = scenario.Text("mode") == "catchUp";
        if (catchUp)
            rig.Pool.Events.AddRange(wraps);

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
        await rig.StopAsync();

        var expected = scenario.GetProperty("expected");
        ReceiveScenarios.AssertSame(
            ReceiveScenarios.ExpectedTables(expected, settings: true).ToJsonString(),
            ReceiveScenarios.ActualTables(rig.Db, settings: true).ToJsonString()
        );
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

    private static async Task QuietAsync(ListenerRig rig, int polls)
    {
        var last = "";
        var steady = 0;
        for (var tries = 0; steady < polls && tries < 750; tries++)
        {
            await Task.Delay(20, TestContext.Current.CancellationToken);
            var key = string.Join(
                '|',
                rig.Pool.Events.Count,
                rig.Count("SELECT COUNT(*) AS n FROM messages"),
                rig.Count("SELECT COUNT(*) AS n FROM pending_threads"),
                rig.Count("SELECT COUNT(*) AS n FROM contacts"),
                rig.Count("SELECT COUNT(*) AS n FROM image_fetches"),
                rig.Count("SELECT COUNT(*) AS n FROM threads"),
                rig.Count("SELECT COUNT(*) AS n FROM invites")
            );
            steady = key == last ? steady + 1 : 0;
            last = key;
        }
    }
}

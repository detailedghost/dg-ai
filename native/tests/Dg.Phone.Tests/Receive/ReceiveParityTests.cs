using Dg.Phone.Store;

namespace Dg.Phone.Tests.Receive;

public sealed class ReceiveParityTests
{
    private const string File = ReceiveScenarios.File;

    public static TheoryData<string> Scenarios => PhoneFixtures.RowNames(File, "scenarios");

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task Pipeline_FixtureEvents_WritesTheSameRowsLogsAndReceiptsAsTheBun(string name)
    {
        var scenario = PhoneFixtures.Row(File, "scenarios", name);
        var me = Person.Of(scenario.Bytes("me"));
        var parties = ReceiveScenarios.Parties(scenario);
        using var rig = new ReceiveRig(me: me, relay: scenario.Text("relay"));
        ReceiveScenarios.Seed(
            rig.Db,
            rig.Relay,
            rig.Now,
            rig.Me,
            scenario.GetProperty("setup"),
            parties["alice"].Person
        );
        var epochBefore = PhoneStore.ReadAdmissionEpoch(rig.Db);
        var wraps = ReceiveScenarios.Wraps(scenario);

        if (scenario.Text("mode") == "catchUp")
            rig.CatchUp(wraps.ToArray());
        else
            foreach (var wrap in wraps)
                rig.Live(wrap);
        await rig.SettleAsync();

        var expected = scenario.GetProperty("expected");
        ReceiveScenarios.AssertSame(
            ReceiveScenarios.ExpectedTables(expected, settings: false).ToJsonString(),
            ReceiveScenarios.ActualTables(rig.Db, settings: false).ToJsonString()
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
            ReceiveScenarios.Logged(rig.Logs)
        );
        ReceiveScenarios.AssertSame(
            expected.GetProperty("sends").GetRawText(),
            ReceiveScenarios.SendsOf(rig.Pool.Events, parties).ToJsonString()
        );
    }
}

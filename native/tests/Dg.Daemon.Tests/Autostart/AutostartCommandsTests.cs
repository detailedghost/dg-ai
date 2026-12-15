using Dg.Daemon.Autostart;

namespace Dg.Daemon.Tests.Autostart;

public sealed class AutostartCommandsTests
{
    public static TheoryData<string> Names() => AutostartFixtures.CommandNames();

    [Fact]
    public void Fixtures_HoldRestartAndStopRowsForEachKindAndTheLaunchdMissingPathError()
    {
        var cases = AutostartFixtures.Commands();

        foreach (var kind in Enum.GetValues<AutostartKind>())
        {
            Assert.Contains(cases, item => item.Function == "restart" && item.Kind == kind);
            Assert.Contains(cases, item => item.Function == "stop" && item.Kind == kind);
        }
        Assert.Contains(cases, item => item.Function == "restart" && item.Kind == AutostartKind.Launchd && item.Throws);
    }

    [Theory]
    [MemberData(nameof(Names))]
    public void Builders_FixtureInput_GiveTheBunArgvLists(string name)
    {
        var item = AutostartFixtures.Commands().Single(candidate => candidate.Name == name);

        if (item.Throws)
        {
            Assert.ThrowsAny<Exception>(() => AutostartCommands.ManagedRestart(item.Kind, item.Uid, "dg-daemon", item.UnitPath));
            return;
        }
        var built = item.Function == "restart"
            ? AutostartCommands.ManagedRestart(item.Kind, item.Uid, "dg-daemon", item.UnitPath)
            : AutostartCommands.ManagedStop(item.Kind, item.Uid, "dg-daemon");

        Assert.Equal(item.Argv, built.Select(argv => argv.ToArray()).ToArray());
    }

    [Fact]
    public void ManagedRestart_Systemd_RestartsTheDaemonUnitOnce()
    {
        Assert.Equal([["systemctl", "--user", "restart", "dg-daemon.service"]], AutostartCommands.ManagedRestart(AutostartKind.Systemd, 1000, "dg-daemon", null).Select(argv => argv.ToArray()).ToArray());
    }

    [Fact]
    public void ManagedStop_Task_EndsTheTaskByName()
    {
        Assert.Equal([["schtasks", "/End", "/TN", "dg-daemon"]], AutostartCommands.ManagedStop(AutostartKind.Task, 0, "dg-daemon").Select(argv => argv.ToArray()).ToArray());
    }
}

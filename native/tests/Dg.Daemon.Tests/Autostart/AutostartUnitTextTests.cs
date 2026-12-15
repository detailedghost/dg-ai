using Dg.Daemon.Autostart;

namespace Dg.Daemon.Tests.Autostart;

public sealed class AutostartUnitTextTests
{
    public static TheoryData<string> Names() => AutostartFixtures.UnitNames();

    [Fact]
    public void Fixtures_HoldEachUnitKindAndTheWindowsBytesWithTheirByteOrderMark()
    {
        var cases = AutostartFixtures.Units();

        Assert.Contains(cases, item => item.Kind == "systemd" && item.Spec.DgHome is not null && item.XdgEnv.Count > 0);
        Assert.Contains(cases, item => item.Kind == "systemd" && item.Spec.RestartPreventExitStatus is { Count: > 0 });
        Assert.Contains(cases, item => item.Kind == "systemd" && item.Spec.DgHome is null);
        Assert.Contains(cases, item => item.Kind == "launchd");
        Assert.Contains(cases, item => item.Kind == "task" && item.Text is not null);
        Assert.Contains(cases, item => item.Kind == "task-bytes" && item.Bytes is [0xFF, 0xFE, ..]);
        Assert.Equal(cases.Count, cases.Select(item => item.Name).Distinct(StringComparer.Ordinal).Count());
    }

    [Theory]
    [MemberData(nameof(Names))]
    public void Builders_FixtureInput_GiveTheBunUnitBytes(string name)
    {
        var item = AutostartFixtures.Units().Single(candidate => candidate.Name == name);

        switch (item.Kind)
        {
            case "systemd":
                Assert.Equal(item.Text, AutostartUnits.SystemdText(item.Spec, item.XdgEnv));
                break;
            case "launchd":
                Assert.Equal(item.Text, AutostartUnits.LaunchdText(item.Spec));
                break;
            case "task":
                Assert.Equal(item.Text, AutostartUnits.WindowsTaskXml(item.Spec));
                break;
            case "task-bytes":
                Assert.Equal(item.Bytes, AutostartUnits.WindowsTaskXmlBytes(item.Spec));
                break;
            default:
                Assert.Fail($"unknown fixture kind {item.Kind}");
                break;
        }
    }

    [Fact]
    public void WindowsTaskXmlBytes_StartsWithTheUtf16LittleEndianMarkAndEncodesTheXmlText()
    {
        var spec = new AutostartSpec { Name = "dg-daemon", Argv = ["C:\\dg\\bin\\current\\dg.exe", "daemon", "serve"], LogPath = "C:\\log\\a.log" };

        var bytes = AutostartUnits.WindowsTaskXmlBytes(spec);

        Assert.Equal([(byte)0xFF, 0xFE], bytes[..2]);
        Assert.Equal(AutostartUnits.WindowsTaskXml(spec), System.Text.Encoding.Unicode.GetString(bytes, 2, bytes.Length - 2));
    }

    [Fact]
    public void SystemdText_DaemonSpec_RunsTheCurrentLinkWithDaemonServeAndPreventsRestartOnThreeAndSeventyEight()
    {
        var spec = new AutostartSpec
        {
            Name = "dg-daemon",
            Argv = ["/data/bin/current/dg", "daemon", "serve"],
            LogPath = "/log/a.log",
            RestartPreventExitStatus = [3, 78],
        };

        var text = AutostartUnits.SystemdText(spec, new Dictionary<string, string>());

        Assert.Contains("ExecStart=\"/data/bin/current/dg\" \"daemon\" \"serve\"\n", text, StringComparison.Ordinal);
        Assert.Contains("RestartPreventExitStatus=3 78\n", text, StringComparison.Ordinal);
        Assert.DoesNotContain("\r", text, StringComparison.Ordinal);
    }
}

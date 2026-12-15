using Dg.Core.Daemon;

namespace Dg.Core.Tests.Daemon;

public sealed class LegacyDaemonIdentityTests
{
    public static TheoryData<string[], bool> ServeArgs() =>
        new()
        {
            { ["bun", "/x/pkg/dg-daemon/src/index.ts", "serve"], true },
            { ["/usr/bin/dg-daemon", "serve"], true },
            { ["dg-daemon", "__serve"], true },
            { ["C:\\dg\\dg-daemon.exe", "serve"], true },
            { ["/home/u/.local/share/dg/bin/current/dg", "daemon", "serve"], true },
            { ["dg", "daemon", "serve"], true },
            { ["C:\\dg\\bin\\current\\dg.exe", "daemon", "serve"], true },
            { ["dg", "daemon", "status"], false },
            { ["dg", "daemon"], false },
            { ["notdg", "daemon", "serve"], false },
            { ["/bin/vim", "serve"], false },
            { ["dg-daemon-extra", "serve"], false },
            { ["/usr/bin/dg-daemon", "status"], false },
            { [], false },
        };

    [Theory]
    [MemberData(nameof(ServeArgs))]
    public void IsDaemonServeArgs_GivesTheVerdictOfTheBunCheck(string[] args, bool expected)
    {
        Assert.Equal(expected, LegacyDaemonIdentity.IsDaemonServeArgs(args));
    }

    private static ProcessIdentity.Found Serving(double startMs) => new(["dg", "daemon", "serve"], startMs);

    [Fact]
    public void Classify_DeadProcess_IsForeign()
    {
        Assert.Equal(DaemonOwnership.Foreign, LegacyDaemonIdentity.Classify(new ProcessIdentity.Dead(), 1000));
    }

    [Fact]
    public void Classify_UnknownProcess_IsUnknown()
    {
        Assert.Equal(DaemonOwnership.Unknown, LegacyDaemonIdentity.Classify(new ProcessIdentity.Unknown(), 1000));
    }

    [Fact]
    public void Classify_ProcessThatIsNotAServeCommand_IsForeign()
    {
        var identity = new ProcessIdentity.Found(["vim", "notes"], 10);

        Assert.Equal(DaemonOwnership.Foreign, LegacyDaemonIdentity.Classify(identity, 1000));
    }

    [Fact]
    public void Classify_ServeCommandWithNoPidFileTime_IsUnknown()
    {
        Assert.Equal(DaemonOwnership.Unknown, LegacyDaemonIdentity.Classify(Serving(10), null));
    }

    [Fact]
    public void Classify_StartTwoThousandMillisecondsAfterThePidFileWrite_IsOurs()
    {
        Assert.Equal(DaemonOwnership.Ours, LegacyDaemonIdentity.Classify(Serving(1000 + 2000), 1000));
    }

    [Fact]
    public void Classify_StartTwoThousandAndOneMillisecondsAfterThePidFileWrite_IsForeign()
    {
        Assert.Equal(DaemonOwnership.Foreign, LegacyDaemonIdentity.Classify(Serving(1000 + 2001), 1000));
    }

    [Fact]
    public void Classify_StartBeforeThePidFileWrite_IsOurs()
    {
        Assert.Equal(DaemonOwnership.Ours, LegacyDaemonIdentity.Classify(Serving(1), 1000));
    }

    [Fact]
    public void Identify_PidOfAnExitedChild_IsForeign()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "the /proc reader is Linux only");
        using var child = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("true") { UseShellExecute = false })!;
        var pid = child.Id;
        child.WaitForExit();
        var pidFile = Path.GetTempFileName();
        try
        {
            Assert.Equal(DaemonOwnership.Foreign, LegacyDaemonIdentity.Identify(pid, pidFile));
        }
        finally
        {
            File.Delete(pidFile);
        }
    }

    [Fact]
    public void Identify_LiveProcessThatIsNotADaemon_IsForeign()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "the /proc reader is Linux only");
        var pidFile = Path.GetTempFileName();
        try
        {
            Assert.Equal(DaemonOwnership.Foreign, LegacyDaemonIdentity.Identify(Environment.ProcessId, pidFile));
        }
        finally
        {
            File.Delete(pidFile);
        }
    }
}

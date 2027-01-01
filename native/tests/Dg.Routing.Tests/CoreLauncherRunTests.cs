using System.Runtime.Versioning;
using Dg.Core.Abstractions;

namespace Dg.Routing.Tests;

[SupportedOSPlatform("linux")]
[SupportedOSPlatform("macos")]
[Collection("dg-core scripts")]
public sealed class CoreLauncherRunTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-core-run-test").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private string Script(string body, UnixFileMode mode = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute)
    {
        var path = Path.Combine(_dir, "dg-core");
        File.WriteAllText(path, $"#!/bin/sh\n{body}\n");
        File.SetUnixFileMode(path, mode);
        return path;
    }

    [Fact]
    public void Run_ChildExits78_ReturnsSeventyEight()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake dg-core is a POSIX script");
        ICoreRunner runner = new CoreLauncher(Script("exit 78"));

        Assert.Equal(78, runner.Run(["daemon", "__prestart"]));
    }

    [Fact]
    public void Run_ChildExitsZero_ReturnsZeroAndTheCallerKeepsRunning()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake dg-core is a POSIX script");
        var launcher = new CoreLauncher(Script("exit 0"));

        Assert.Equal(0, launcher.Run(["daemon", "__prestart"]));
        Assert.Equal(0, launcher.Run(["daemon", "__prestart"]));
    }

    [Fact]
    public void Run_ChildScript_ReceivesArgvAndEnv()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake dg-core is a POSIX script");
        var log = Path.Combine(_dir, "log");
        var launcher = new CoreLauncher(Script($"printf '%s|' \"$@\" > '{log}'\nprintf '%s' \"$DG_RUN_PROBE\" >> '{log}'\nexit 0"));
        Environment.SetEnvironmentVariable("DG_RUN_PROBE", "probe-value");
        try
        {
            var code = launcher.Run(["daemon", "__prestart", "has space"]);

            Assert.Equal(0, code);
            Assert.Equal("daemon|__prestart|has space|probe-value", File.ReadAllText(log));
        }
        finally
        {
            Environment.SetEnvironmentVariable("DG_RUN_PROBE", null);
        }
    }

    [Fact]
    public void Run_MissingCore_Returns127WithoutStarting()
    {
        var launcher = new CoreLauncher(Path.Combine(_dir, "dg-core"));

        Assert.Equal(127, launcher.Run(["daemon", "__prestart"]));
    }

    [Fact]
    public void Run_NonExecutableCore_Returns126()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake dg-core is a POSIX script");
        var launcher = new CoreLauncher(Script("exit 0", UnixFileMode.UserRead | UnixFileMode.UserWrite));

        Assert.Equal(126, launcher.Run(["daemon", "__prestart"]));
    }

    [Fact]
    public void Run_ChildKilledBySignal_ReturnsAnExitInsideZeroToTwoFiftyFive()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake dg-core is a POSIX script");
        var launcher = new CoreLauncher(Script("kill -9 $$"));

        var code = launcher.Run(["daemon", "__prestart"]);

        Assert.InRange(code, 0, 255);
        Assert.NotEqual(0, code);
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(256)]
    [InlineData(int.MinValue)]
    [InlineData(int.MaxValue)]
    public void FromChild_CodeOutsideZeroToTwoFiftyFive_MapsToOne(int code)
    {
        Assert.Equal(1, ExitCodes.FromChild(code));
        Assert.NotEqual(ExitCodes.NotNative, ExitCodes.FromChild(code));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(78)]
    [InlineData(126)]
    [InlineData(127)]
    [InlineData(255)]
    public void FromChild_CodeInsideZeroToTwoFiftyFive_PassesThrough(int code)
    {
        Assert.Equal(code, ExitCodes.FromChild(code));
    }

    [Fact]
    public void Run_NonExecutableCore_NeverStartsItAndDiffersFromTheMissingCoreCode()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake dg-core is a POSIX script");
        var marker = Path.Combine(_dir, "started");
        var core = Script($"touch '{marker}'", UnixFileMode.UserRead | UnixFileMode.UserWrite);

        var notExecutable = new CoreLauncher(core).Run(["daemon", "__prestart"]);
        var missing = new CoreLauncher(Path.Combine(_dir, "absent")).Run(["daemon", "__prestart"]);

        Assert.Equal(126, notExecutable);
        Assert.Equal(127, missing);
        Assert.False(File.Exists(marker));
    }

    [Fact]
    public void Run_CoreExecutableByGroupOnly_IsStillStarted()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake dg-core is a POSIX script");
        var marker = Path.Combine(_dir, "started");
        var core = Script($"touch '{marker}'", UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute | UnixFileMode.GroupExecute);

        Assert.Equal(0, new CoreLauncher(core).Run(["x"]));
        Assert.True(File.Exists(marker));
    }
}

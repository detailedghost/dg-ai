using Dg.Daemon.Errors;

namespace Dg.Daemon.Tests.Serve;

public sealed class WslGuardDetectTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-wsl-detect-").FullName;
    private readonly string _bin;
    private readonly string _home;

    public WslGuardDetectTests()
    {
        _bin = Directory.CreateDirectory(Path.Combine(_root, "bin")).FullName;
        _home = Directory.CreateDirectory(Path.Combine(_root, "home")).FullName;
    }

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private string WslConfig => Path.Combine(_home, ".wslconfig");

    private string PathArgFile => Path.Combine(_root, "wslpath-arg");

    private void Shim(string name, string body)
    {
        var path = Path.Combine(_bin, name);
        File.WriteAllText(path, $"#!/bin/sh\n{body}\n");
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }

    private void WindowsSide(string profile = "C:\\Users\\dev", string? wslConfig = null)
    {
        Shim("cmd.exe", $"printf '%s\\r\\n' '{profile}'");
        Shim("wslpath", $"printf '%s' \"$2\" > '{PathArgFile}'\nprintf '%s\\n' '{WslConfig}'");
        if (wslConfig is not null)
            File.WriteAllText(WslConfig, wslConfig);
    }

    private Dictionary<string, string?> Env() =>
        new() { ["PATH"] = _bin, ["HOME"] = _home, ["DG_WSL_NETWORKING_MODE"] = null };

    private static bool Wsl() => true;

    [Theory]
    [InlineData("[wsl2]\nnetworkingMode=mirrored\n")]
    [InlineData("[wsl2]\nNetworkingMode = Mirrored\n")]
    [InlineData("[wsl2]\nmemory=4GB\nnetworkingmode=MIRRORED\nswap=0\n")]
    public void Check_WslConfigSaysMirrored_ReturnsMirrored(string config)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "unix shims");
        WindowsSide(wslConfig: config);

        Assert.Equal("mirrored", WslGuard.Check(Env(), Wsl));
    }

    [Theory]
    [InlineData("[wsl2]\nnetworkingMode=nat\n")]
    [InlineData("[wsl2]\nmemory=4GB\n")]
    [InlineData(null)]
    public void Check_WslConfigNatMissingKeyOrMissingFile_RefusesWithExitThree(string? config)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "unix shims");
        WindowsSide(wslConfig: config);

        var failure = Assert.Throws<DaemonCliException>(() => WslGuard.Check(Env(), Wsl));

        Assert.Equal(DaemonExitCodes.WslNatNetworking, failure.ExitCode);
    }

    [Fact]
    public void Check_DetectAsksWslpathForTheProfileWslConfigWithOneTrailingNewlineStripped()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "unix shims");
        WindowsSide("C:\\Users\\dev", "[wsl2]\nnetworkingMode=mirrored\n");

        WslGuard.Check(Env(), Wsl);

        Assert.Equal("C:\\Users\\dev\\.wslconfig", File.ReadAllText(PathArgFile));
    }

    [Fact]
    public void Check_NoCmdExeOnPath_ReturnsUnknown()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "unix shims");
        Shim("wslpath", "exit 0");

        Assert.Equal("unknown", WslGuard.Check(Env(), Wsl));
    }

    [Fact]
    public void Check_CmdExeExitsNonzero_ReturnsUnknown()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "unix shims");
        WindowsSide(wslConfig: "[wsl2]\nnetworkingMode=nat\n");
        Shim("cmd.exe", "exit 1");

        Assert.Equal("unknown", WslGuard.Check(Env(), Wsl));
    }

    [Fact]
    public void Check_WslpathExitsNonzero_ReturnsUnknown()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "unix shims");
        WindowsSide(wslConfig: "[wsl2]\nnetworkingMode=nat\n");
        Shim("wslpath", "exit 1");

        Assert.Equal("unknown", WslGuard.Check(Env(), Wsl));
    }
}

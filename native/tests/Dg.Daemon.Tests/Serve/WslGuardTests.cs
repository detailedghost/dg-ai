using Dg.Daemon.Errors;

namespace Dg.Daemon.Tests.Serve;

public sealed class WslGuardTests
{
    private static Dictionary<string, string?> Env(string? mode, string path = "") =>
        new() { ["DG_WSL_NETWORKING_MODE"] = mode, ["PATH"] = path };

    private static bool Wsl() => true;

    private static bool NotWsl() => false;

    [Fact]
    public void Check_NotWsl_ReturnsNotApplicableWhateverTheModeVariableSays()
    {
        Assert.Equal(WslGuard.NotWsl, WslGuard.Check(Env("nat"), NotWsl));
    }

    [Theory]
    [InlineData("mirrored", "mirrored")]
    [InlineData("MIRRORED", "mirrored")]
    [InlineData("  Mirrored  ", "mirrored")]
    [InlineData("unknown", "unknown")]
    public void Check_WslWithAKnownModeVariable_ReturnsThatMode(string value, string expected)
    {
        Assert.Equal(expected, WslGuard.Check(Env(value), Wsl));
    }

    [Theory]
    [InlineData("nat")]
    [InlineData("NAT")]
    public void Check_WslInNatMode_ThrowsExitThreeWithTheRemediationText(string value)
    {
        var failure = Assert.Throws<DaemonCliException>(() => WslGuard.Check(Env(value), Wsl));

        Assert.Equal(DaemonExitCodes.WslNatNetworking, failure.ExitCode);
        Assert.StartsWith("dg daemon refuses to start on WSL in NAT networking mode: ", failure.Message, StringComparison.Ordinal);
        Assert.Contains("networkingMode=mirrored", failure.Message, StringComparison.Ordinal);
        Assert.Contains("wsl --shutdown", failure.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Check_WslWithAnUnrecognizedModeVariable_ThrowsExitThreeNamingTheValue()
    {
        var failure = Assert.Throws<DaemonCliException>(() => WslGuard.Check(Env("bridged"), Wsl));

        Assert.Equal(DaemonExitCodes.WslNatNetworking, failure.ExitCode);
        Assert.Equal("DG_WSL_NETWORKING_MODE must be one of mirrored, nat, unknown, got \"bridged\"", failure.Message);
    }

    [Fact]
    public void Check_WslDistroNameInTheEnvironment_CountsAsWslWithNoDetector()
    {
        var env = Env("mirrored");
        env["WSL_DISTRO_NAME"] = "Ubuntu";

        Assert.Equal("mirrored", WslGuard.Check(env));
    }

    [Fact]
    public void Check_EmptyModeVariableAndNoWindowsToolsOnPath_ReturnsUnknown()
    {
        Assert.Equal("unknown", WslGuard.Check(Env("", ""), Wsl));
    }
}

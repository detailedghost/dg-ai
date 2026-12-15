using Dg.Daemon.Gate;
using Dg.Daemon.Tests.Commands;

namespace Dg.Daemon.Tests.Gate;

public sealed class DaemonGateTests
{
    private static ProgramRig Rig(string? variable, string? config = null)
    {
        var rig = new ProgramRig();
        if (variable is null)
            rig.Env.Remove("DG_DAEMON_NATIVE");
        else
            rig.Env["DG_DAEMON_NATIVE"] = variable;
        if (config is not null)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(rig.Paths.ConfigTomlPath)!);
            File.WriteAllText(rig.Paths.ConfigTomlPath, config);
        }
        return rig;
    }

    [Fact]
    public void IsNative_NoVariableAndNoConfigFile_IsTrue()
    {
        using var rig = Rig(null);

        Assert.True(DaemonGate.IsNative(rig.Env));
    }

    [Theory]
    [InlineData("0", null, false)]
    [InlineData("1", null, true)]
    [InlineData(null, "[daemon]\nnative = false\n", false)]
    [InlineData(null, "[daemon]\nnative = true\n", true)]
    [InlineData("1", "[daemon]\nnative = false\n", true)]
    [InlineData("0", "[daemon]\nnative = true\n", false)]
    [InlineData("2", "[daemon]\nnative = false\n", false)]
    [InlineData("2", "[daemon]\nnative = true\n", true)]
    [InlineData("", "[daemon]\nnative = false\n", false)]
    [InlineData("", "[daemon]\nnative = true\n", true)]
    [InlineData("true", "[daemon]\nnative = false\n", false)]
    [InlineData(" 1", "[daemon]\nnative = false\n", false)]
    public void IsNative_VariableAndConfigKey_FollowTheEnvThenConfigThenDefaultOrder(string? variable, string? config, bool expected)
    {
        using var rig = Rig(variable, config);

        Assert.Equal(expected, DaemonGate.IsNative(rig.Env));
    }

    [Theory]
    [InlineData("[daemon\nnative = false\n")]
    [InlineData("[daemon]\nnative = \"yes\"\n")]
    public void IsNative_ConfigThatDoesNotParse_IsFalse(string config)
    {
        using var rig = Rig(null, config);

        Assert.False(DaemonGate.IsNative(rig.Env));
    }

    [Theory]
    [InlineData("2")]
    [InlineData("")]
    public void IsNative_ValueOtherThanZeroOrOneWithABrokenConfig_IsFalse(string variable)
    {
        using var rig = Rig(variable, "[daemon\n");

        Assert.False(DaemonGate.IsNative(rig.Env));
    }

    [Fact]
    public void IsNative_OneWithABrokenConfig_StaysTrueBecauseTheEnvVarWins()
    {
        using var rig = Rig("1", "[daemon\n");

        Assert.True(DaemonGate.IsNative(rig.Env));
    }

    [Fact]
    public void IsNative_DgFrontZero_IsFalseEvenWithTheDaemonVariableOne()
    {
        using var rig = Rig("1");
        rig.Env["DG_FRONT"] = "0";

        Assert.False(DaemonGate.IsNative(rig.Env));
    }
}

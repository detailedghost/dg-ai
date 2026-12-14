using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

public sealed class WebMcpFormatTests
{
    [Theory]
    [InlineData("dg_a_b", true)]
    [InlineData("dg_a_", false)]
    [InlineData("dg__b", false)]
    [InlineData("dg_a__", true)]
    [InlineData("dg_ab_cd_", true)]
    [InlineData("dg_A_b", false)]
    [InlineData("dg_a_b\n", false)]
    [InlineData("dg_1_2", true)]
    [InlineData("dg_a-b_c", false)]
    [InlineData("", false)]
    [InlineData("dg_", false)]
    [InlineData("dg_a", false)]
    [InlineData("dg_a_é", false)]
    [InlineData("DG_a_b", false)]
    [InlineData("dg_a_b ", false)]
    public void IsDgToolName_Name_GivesTheVerdictOfTheBunPattern(string name, bool expected)
    {
        Assert.Equal(expected, WebMcpFormat.IsDgToolName(name));
    }

    [Fact]
    public void IsDgToolName_LongName_IsNotLimitedInLength()
    {
        Assert.True(WebMcpFormat.IsDgToolName($"dg_{new string('a', 100)}_b"));
        Assert.True(WebMcpFormat.IsDgToolName($"dg_a_{new string('b', 200)}"));
    }

    [Fact]
    public void IsDgToolName_NullName_Throws()
    {
        Assert.Throws<ArgumentNullException>(() => WebMcpFormat.IsDgToolName(null!));
    }
}

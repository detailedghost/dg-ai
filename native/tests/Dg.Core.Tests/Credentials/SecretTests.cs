using System.Reflection;
using Dg.Core.Credentials;

namespace Dg.Core.Tests.Credentials;

public sealed class SecretTests
{
    private sealed record Holder(string Name, Secret Token);

    [Fact]
    public void Reveal_GivenValue_ReturnsIt()
    {
        var secret = new Secret("value-123");

        Assert.Equal("value-123", secret.Reveal());
    }

    [Theory]
    [InlineData("same-value", "same-value", true)]
    [InlineData("same-value", "other-value", false)]
    [InlineData("short", "shorter-value", false)]
    public void FixedTimeEquals_ComparesContent(string left, string right, bool expected)
    {
        Assert.Equal(expected, new Secret(left).FixedTimeEquals(new Secret(right)));
    }

    [Fact]
    public void ToString_Secret_PrintsRedactedWithoutTheValue()
    {
        var secret = new Secret("value-must-not-print");

        Assert.Equal("[redacted]", secret.ToString());
    }

    [Fact]
    public void ToString_RecordHoldingASecret_DoesNotContainTheValue()
    {
        var holder = new Holder("owner", new Secret("value-must-not-print"));

        var text = holder.ToString();

        Assert.DoesNotContain("value-must-not-print", text, StringComparison.Ordinal);
        Assert.Contains("[redacted]", text, StringComparison.Ordinal);
    }

    [Fact]
    public void GetHashCode_DifferentValues_GivesTheSameConstant()
    {
        Assert.Equal(new Secret("one-value").GetHashCode(), new Secret("another-value").GetHashCode());
    }

    [Fact]
    public void Equals_TwoSecretsWithTheSameValue_UsesReferenceEquality()
    {
        var first = new Secret("same-value");
        var second = new Secret("same-value");

        Assert.False(first.Equals(second));
        Assert.True(first.Equals(first));
    }

    [Fact]
    public void Secret_Type_IsSealedAndHasNoImplicitConversionToString()
    {
        Assert.True(typeof(Secret).IsSealed);
        Assert.DoesNotContain(
            typeof(Secret).GetMethods(BindingFlags.Public | BindingFlags.Static),
            method => method.Name is "op_Implicit" or "op_Explicit"
        );
    }

    [Fact]
    public void Secret_Type_ExposesTheValueOnlyThroughReveal()
    {
        var members = typeof(Secret)
            .GetMembers(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
            .Where(member => member.MemberType is MemberTypes.Property or MemberTypes.Field)
            .ToArray();

        Assert.Empty(members);
    }
}

using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class JobDeclarationsTests
{
    public static TheoryData<string> HashRows => JobFixtures.Names("declaration", "hash");

    [Theory]
    [MemberData(nameof(HashRows))]
    public void DeclarationHash_FixtureRow_EqualsTheBunHash(string rowName)
    {
        var row = JobFixtures.Row("declaration", rowName);

        Assert.Equal(row.Text("expect"), JobDeclarations.DeclarationHash(JobFixtures.Parse(row.Text("dgJson"))));
    }

    [Fact]
    public void Fixtures_CoverTheHashEdgeCases()
    {
        var names = JobFixtures.Rows("declaration", "hash").Select(row => row.Text("name")).ToHashSet();

        foreach (var edge in new[] { "non-bmp", "lone-surrogate", "u-2028", "number-1e21", "negative-zero" })
            Assert.Contains(edge, names);
    }

    [Fact]
    public void DeclarationHash_KeyOrder_DoesNotChangeTheHash()
    {
        var first = JobDeclarations.DeclarationHash(JobFixtures.Parse("""{"a":1,"b":[1,2]}"""));
        var second = JobDeclarations.DeclarationHash(JobFixtures.Parse("""{"b":[1,2],"a":1}"""));

        Assert.Equal("8baa73198470c7bb4c3ce142a8fd651affc0310d878bb9bd159e37a573fb4874", first);
        Assert.Equal(first, second);
    }

    [Fact]
    public void DeclarationHash_NonBmpLoneSurrogateLineSeparatorExponentAndNegativeZero_EqualsTheBunHash()
    {
        var dg = JobFixtures.Parse("{\"-0\":-0,\"x\":1e21,\"\\ud800\":\"\\u2028\\ud83d\\ude00\"}");

        Assert.Equal("b6f5e2d67fa4b13570de343ed99b0538bb5d0fb3e9db8f819ae84afc424f932b", JobDeclarations.DeclarationHash(dg));
    }

    public static TheoryData<string> ParseRows => JobFixtures.Names("declaration", "parse");

    [Theory]
    [MemberData(nameof(ParseRows))]
    public void ParseJobDeclaration_FixtureRow_GivesTheBunDeclarationOrError(string rowName)
    {
        var row = JobFixtures.Row("declaration", rowName);
        var context = new DeclarationContext(row.Text("source"), row.Text("sourceDir"), row.Text("stateRoot"));

        var now = DateTimeOffset.Parse(row.Text("now"), System.Globalization.CultureInfo.InvariantCulture);
        var zone = TimeZoneInfo.FindSystemTimeZoneById(row.Text("tz"));

        var parsed = JobDeclarations.ParseJobDeclaration(JobFixtures.Parse(row.Text("packageJson")), context, now, zone);

        var expectKey = OperatingSystem.IsWindows() && row.Has("expectWin32") ? "expectWin32" : "expect";

        Assert.Equal(JobFixtures.Compact(row.At(expectKey)), JobDeclarationProjection.Of(parsed));
    }
}

using Dg.Phone.Send;

namespace Dg.Phone.Tests.Send;

public sealed class RelayCanonTests
{
    public static TheoryData<int> Rows => SendFixtures.Indexes(SendFixtures.Canonical, "canonical", "rows");

    [Theory]
    [MemberData(nameof(Rows))]
    public void Canonical_FixtureInput_GivesTheBunOutput(int index)
    {
        var row = SendFixtures.At(SendFixtures.Canonical, index, "canonical", "rows");

        var actual = RelayCanon.Canonical(row.GetProperty("input").GetString()!);

        Assert.Equal(row.GetProperty("output").GetString(), actual);
    }

    [Theory]
    [InlineData("ws://127.0.0.1:7447", "ws://127.0.0.1:7447")]
    [InlineData("ws://localhost:9", "ws://localhost:9")]
    [InlineData("ws://relay.example", null)]
    [InlineData("ws://10.0.0.1:9", null)]
    public void Canonical_CleartextUrl_PassesOnlyOnLoopback(string input, string? expected) =>
        Assert.Equal(expected, RelayCanon.Canonical(input));
}

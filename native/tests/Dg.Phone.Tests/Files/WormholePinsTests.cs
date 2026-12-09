using System.Text.Json;
using Dg.Phone.Files;

namespace Dg.Phone.Tests.Files;

public sealed class WormholePinsTests
{
    private const string File = "files/wormhole.json";

    [Fact]
    public void Pins_AndVersion_MatchTheBunPins()
    {
        using var document = PhoneFixtures.Load(File);
        var root = document.RootElement;

        Assert.Equal(WormholePins.Version, root.GetProperty("version").GetString());
        var pins = root.GetProperty("pins").EnumerateObject().ToDictionary(static p => p.Name, static p => p.Value.GetString()!);
        Assert.Equal(pins.OrderBy(static p => p.Key), WormholePins.Sha256.OrderBy(static p => p.Key));
    }

    [Fact]
    public void Asset_EveryFixturePlatform_MatchesBun()
    {
        using var document = PhoneFixtures.Load(File);

        foreach (var row in document.RootElement.GetProperty("assets").EnumerateArray())
        {
            var expected = row.GetProperty("asset").ValueKind == JsonValueKind.Null ? null : row.Text("asset");
            Assert.Equal(expected, WormholePins.Asset(row.Text("platform"), row.Text("arch")));
        }
    }

    [Fact]
    public void CodePattern_FixtureCodes_AgreeWithBun()
    {
        using var document = PhoneFixtures.Load(File);

        foreach (var row in document.RootElement.GetProperty("codes").EnumerateArray())
            Assert.Equal(row.GetProperty("valid").GetBoolean(), WormholePins.CodePattern().IsMatch(row.Text("code")));
    }

    [Fact]
    public void FormatBytes_FixtureSizes_MatchTheGoRoundingBunUses()
    {
        using var document = PhoneFixtures.Load(File);

        foreach (var row in document.RootElement.GetProperty("sizes").EnumerateArray())
            Assert.Equal(row.Text("text"), WormholePins.FormatBytes(row.GetProperty("bytes").GetInt64()));
    }

    [Fact]
    public void NewCode_ManyCodes_AllMatchThePatternAndDiffer()
    {
        var codes = Enumerable.Range(0, 200).Select(static _ => WormholePins.NewCode()).ToList();

        Assert.All(codes, static code => Assert.Matches(WormholePins.CodePattern(), code));
        Assert.Equal(200, codes.Distinct().Count());
        Assert.All(codes, static code => Assert.Equal(26, code[(code.IndexOf('-') + 1)..].Length));
        Assert.All(codes, static code => Assert.Equal(8, code.IndexOf('-')));
        Assert.All(codes, static code => Assert.NotEqual('0', code[0]));
    }
}

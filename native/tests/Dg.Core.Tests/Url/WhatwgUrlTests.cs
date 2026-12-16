using Dg.Core.Tests.Daemon;
using Dg.Core.Url;

namespace Dg.Core.Tests.Url;

public sealed class WhatwgUrlTests
{
    private const string UrlFile = "wire/url/urls.json";
    private const string RangeFile = "wire/url/ranges.json";
    private const string LetterFile = "wire/url/letters.json";

    private static readonly string[] RequiredEdges =
    [
        "uppercase-host",
        "non-ascii-host",
        "default-port",
        "port-zero",
        "ipv6-host",
        "percent-encoded-path",
        "dot-segments",
        "fragment",
        "non-http-scheme",
    ];

    public static TheoryData<string> RowNames { get; } = Rows();

    public static TheoryData<string, string, string, string, string, string, string, string> BunParsed { get; } =
        new()
        {
            { "HTTP://Example.COM/a", "http://example.com/a", "http://example.com", "http:", "example.com", "", "/a", "" },
            { "http://bücher.example/x", "http://xn--bcher-kva.example/x", "http://xn--bcher-kva.example", "http:", "xn--bcher-kva.example", "", "/x", "" },
            { "https://example.com:443/p", "https://example.com/p", "https://example.com", "https:", "example.com", "", "/p", "" },
            { "http://example.com:80/", "http://example.com/", "http://example.com", "http:", "example.com", "", "/", "" },
            { "http://example.com:0/", "http://example.com:0/", "http://example.com:0", "http:", "example.com", "0", "/", "" },
            { "http://[::1]:8080/a", "http://[::1]:8080/a", "http://[::1]:8080", "http:", "[::1]", "8080", "/a", "" },
            { "http://[2001:DB8::1]/", "http://[2001:db8::1]/", "http://[2001:db8::1]", "http:", "[2001:db8::1]", "", "/", "" },
            { "https://example.com/a/./b/../c", "https://example.com/a/c", "https://example.com", "https:", "example.com", "", "/a/c", "" },
            { "https://example.com/a%2fb%41/c d?q=1 2#frag", "https://example.com/a%2fb%41/c%20d?q=1%202", "https://example.com", "https:", "example.com", "", "/a%2fb%41/c%20d", "?q=1%202" },
            { "https://example.com/#frag", "https://example.com/", "https://example.com", "https:", "example.com", "", "/", "" },
            { "https://EXAMPLE.com:8443", "https://example.com:8443/", "https://example.com:8443", "https:", "example.com", "8443", "/", "" },
            { "http://example.com/%7Efoo", "http://example.com/%7Efoo", "http://example.com", "http:", "example.com", "", "/%7Efoo", "" },
            { "https://example.com/a b?x=y z", "https://example.com/a%20b?x=y%20z", "https://example.com", "https:", "example.com", "", "/a%20b", "?x=y%20z" },
            { "http://EXAMPLE.com./", "http://example.com./", "http://example.com.", "http:", "example.com.", "", "/", "" },
            { "https://example.com/a/../../b", "https://example.com/b", "https://example.com", "https:", "example.com", "", "/b", "" },
        };

    [Theory]
    [MemberData(nameof(BunParsed))]
    public void TryParse_HttpOrHttpsInput_GivesTheNewUrlOfBun(
        string input,
        string href,
        string origin,
        string protocol,
        string hostname,
        string port,
        string pathname,
        string search
    )
    {
        var parsed = WhatwgUrl.TryParse(input, out var url);

        Assert.True(parsed);
        Assert.NotNull(url);
        Assert.Equal(href, url.Href);
        Assert.Equal(origin, url.Origin);
        Assert.Equal(protocol, url.Protocol);
        Assert.Equal(hostname, url.Hostname);
        Assert.Equal(port, url.Port);
        Assert.Equal(pathname, url.Pathname);
        Assert.Equal(search, url.Search);
    }

    [Theory]
    [InlineData("ftp://example.com/x")]
    [InlineData("file:///etc/passwd")]
    [InlineData("javascript:alert(1)")]
    [InlineData("chrome-extension://abc/page.html")]
    public void TryParse_NonHttpScheme_IsNotParsed(string input)
    {
        Assert.False(WhatwgUrl.TryParse(input, out var url));
        Assert.Null(url);
    }

    [Theory]
    [InlineData("")]
    [InlineData("not a url")]
    [InlineData("http://")]
    [InlineData("http://exa mple.com/")]
    [InlineData("http://example.com:99999/")]
    [InlineData("http://[::1/")]
    public void TryParse_InputBunRejects_IsNotParsed(string input)
    {
        Assert.False(WhatwgUrl.TryParse(input, out var url));
        Assert.Null(url);
    }

    [Fact]
    public void TryParse_AnyPunycodeLabel_NeverThrows()
    {
        const string digits = "abcdefghijklmnopqrstuvwxyz0123456789-";
        var random = new Random(47823);
        var label = new char[12];
        for (var i = 0; i < 20_000; i++)
        {
            var length = random.Next(1, label.Length + 1);
            for (var j = 0; j < length; j++)
                label[j] = digits[random.Next(digits.Length)];
            var input = $"http://xn--{new string(label, 0, length)}/";

            var exception = Record.Exception(() => WhatwgUrl.TryParse(input, out _));

            Assert.Null(exception);
        }
    }

    [Fact]
    public void Fixtures_UrlFile_HoldsRowsWithUniqueNames()
    {
        Assert.NotEmpty(RowNames);
        var names = RowNames.Select(data => data.Data).ToList();
        Assert.Equal(names.Count, names.Distinct(StringComparer.Ordinal).Count());
    }

    [Fact]
    public void Fixtures_UrlFile_HoldsEveryRequiredEdgeRow()
    {
        using var document = DaemonFixtures.Load(UrlFile);
        var edges = document
            .RootElement.GetProperty("rows")
            .EnumerateArray()
            .SelectMany(row => row.TryGetProperty("edge", out var tags) ? tags.EnumerateArray().Select(tag => tag.GetString()!) : [])
            .ToHashSet(StringComparer.Ordinal);

        foreach (var edge in RequiredEdges)
            Assert.Contains(edge, edges);
    }

    [Theory]
    [MemberData(nameof(RowNames))]
    public void TryParse_FixtureRow_EqualsTheNewUrlOfBun(string name)
    {
        var row = DaemonFixtures.Row(UrlFile, name);
        var input = row.GetProperty("input").GetString()!;
        var supported = row.Flag("supported");

        var parsed = WhatwgUrl.TryParse(input, out var url);

        if (row.TryGetProperty("divergence", out var divergence))
        {
            var bunHostname = row.GetProperty("result").GetProperty("hostname").GetString();
            if (divergence.GetString() == "refuses")
                Assert.False(parsed);
            else
                Assert.NotEqual(bunHostname, Assert.IsType<WhatwgUrl>(url).Hostname);
            return;
        }
        Assert.Equal(supported, parsed);
        if (!supported)
        {
            Assert.Null(url);
            return;
        }
        var expected = row.GetProperty("result");
        Assert.NotNull(url);
        Assert.Equal(expected.GetProperty("href").GetString(), url.Href);
        Assert.Equal(expected.GetProperty("origin").GetString(), url.Origin);
        Assert.Equal(expected.GetProperty("protocol").GetString(), url.Protocol);
        Assert.Equal(expected.GetProperty("hostname").GetString(), url.Hostname);
        Assert.Equal(expected.GetProperty("port").GetString(), url.Port);
        Assert.Equal(expected.GetProperty("pathname").GetString(), url.Pathname);
        Assert.Equal(expected.GetProperty("search").GetString(), url.Search);
    }

    private static readonly Dictionary<string, int> AgreedFloor = new(StringComparer.Ordinal)
    {
        ["hebrew"] = 37,
        ["arabic"] = 180,
        ["syriac"] = 48,
        ["arabic-supplement"] = 48,
        ["thaana"] = 39,
        ["nko"] = 52,
        ["arabic-extended-a"] = 42,
        ["devanagari"] = 82,
        ["thai"] = 65,
        ["arabic-presentation-forms-a"] = 64,
        ["arabic-presentation-forms-b"] = 1,
    };

    public static TheoryData<string> RangeBlocks { get; } = RangeBlockNames();

    [Theory]
    [MemberData(nameof(RangeBlocks))]
    public void TryParse_EveryCodePointOfABlock_NeverAcceptsWhatBunRefusesNorGivesAnotherHostname(string block)
    {
        using var document = DaemonFixtures.Load(RangeFile);
        var entry = document.RootElement.GetProperty("blocks").EnumerateArray().Single(candidate => candidate.GetProperty("name").GetString() == block);
        var accepted = entry.GetProperty("accepted");
        var agreed = 0;
        var different = 0;
        var failOpen = new List<string>();

        for (var point = entry.GetProperty("start").GetInt32(); point <= entry.GetProperty("end").GetInt32(); point++)
        {
            if (point is >= 0xD800 and <= 0xDFFF)
                continue;
            var key = point.ToString("X4");
            var parsed = WhatwgUrl.TryParse($"http://{char.ConvertFromUtf32(point)}/", out var url);
            var bunHostname = accepted.TryGetProperty(key, out var host) ? host.GetString() : null;
            if (bunHostname is null)
            {
                if (parsed)
                    failOpen.Add(key);
            }
            else if (parsed && Assert.IsType<WhatwgUrl>(url).Hostname == bunHostname)
                agreed++;
            else if (parsed)
                different++;
        }

        Assert.Empty(failOpen);
        Assert.Equal(0, different);
        Assert.True(agreed >= AgreedFloor.GetValueOrDefault(block), $"{block}: {agreed} agreed code points");
    }

    private static readonly string[] OutsideMappedBlocks =
    [
        "latin-1-supplement",
        "latin-extended-a",
        "latin-extended-b",
        "latin-extended-additional",
        "letterlike-symbols",
        "linear-b-syllabary",
        "old-italic",
        "gothic",
        "deseret",
        "osage",
        "vithkuqi",
        "warang-citi",
        "medefaidrin",
        "adlam",
    ];

    private static readonly HashSet<string> KnownFailOpen = [];

    private static readonly Dictionary<string, int> KnownHostnameDifferences = new(StringComparer.Ordinal);

    private static readonly Dictionary<string, (int Agreed, int Refused)> OutsideMappedCounts = new(StringComparer.Ordinal)
    {
        ["latin-1-supplement"] = (62, 28),
        ["latin-extended-a"] = (121, 7),
        ["latin-extended-b"] = (196, 12),
        ["latin-extended-additional"] = (254, 2),
        ["letterlike-symbols"] = (5, 71),
        ["linear-b-syllabary"] = (211, 0),
        ["old-italic"] = (35, 4),
        ["gothic"] = (25, 2),
        ["deseret"] = (80, 0),
        ["osage"] = (72, 0),
        ["vithkuqi"] = (70, 0),
        ["warang-citi"] = (75, 9),
        ["medefaidrin"] = (64, 27),
        ["adlam"] = (78, 3),
    };

    public static TheoryData<string> OutsideMappedBlockNames { get; } = [.. OutsideMappedBlocks];

    [Theory]
    [MemberData(nameof(OutsideMappedBlockNames))]
    public void TryParse_EveryCodePointOutsideTheMappedBlocks_SucceedsOnlyWhereBunGaveTheSameHostname(string block)
    {
        using var document = DaemonFixtures.Load(RangeFile);
        var entry = document.RootElement.GetProperty("blocks").EnumerateArray().Single(candidate => candidate.GetProperty("name").GetString() == block);
        var accepted = entry.GetProperty("accepted");
        var agreed = 0;
        var refused = 0;
        var different = new List<string>();
        var failOpen = new List<string>();

        for (var point = entry.GetProperty("start").GetInt32(); point <= entry.GetProperty("end").GetInt32(); point++)
        {
            if (point is >= 0xD800 and <= 0xDFFF)
                continue;
            Assert.False(IdnaTable.IsInMappedBlock(point), $"{block}: {point:X4} lies in a mapped block");
            var key = point.ToString("X4");
            var parsed = WhatwgUrl.TryParse($"http://{char.ConvertFromUtf32(point)}/", out var url);
            var bunHostname = accepted.TryGetProperty(key, out var host) ? host.GetString() : null;
            if (bunHostname is null)
            {
                if (parsed)
                    failOpen.Add(key);
            }
            else if (!parsed)
                refused++;
            else if (Assert.IsType<WhatwgUrl>(url).Hostname == bunHostname)
                agreed++;
            else
                different.Add(key);
        }

        Assert.Empty(KnownFailOpen);
        Assert.Empty(failOpen);
        Assert.Equal(KnownHostnameDifferences.GetValueOrDefault(block), different.Count);
        var (agreedPinned, refusedPinned) = OutsideMappedCounts[block];
        Assert.Equal(agreedPinned, agreed);
        Assert.Equal(refusedPinned, refused);
    }

    [Theory]
    [InlineData(0x00AA)]
    [InlineData(0x00BA)]
    [InlineData(0x00B5)]
    [InlineData(0x0133)]
    [InlineData(0x01C6)]
    public void IdnaTable_CompatibilityMappedLetter_IsNotKeptAndNoHostWithItIsParsed(int point)
    {
        var letter = char.ConvertFromUtf32(point);

        Assert.False(IdnaTable.IsInMappedBlock(point));
        Assert.False(IdnaTable.IsKeptLetter(point));
        Assert.False(WhatwgUrl.TryParse($"http://{letter}.com/", out _));
        Assert.False(WhatwgUrl.TryParse($"http://a{letter}b/", out _));
    }

    [Theory]
    [InlineData(0x00AA)]
    [InlineData(0x00BA)]
    [InlineData(0x00B5)]
    [InlineData(0x0133)]
    [InlineData(0x01C6)]
    public void TryParse_DecodedPunycodeLabelHoldingACompatibilityMappedLetter_IsRefused(int point)
    {
        var letter = char.ConvertFromUtf32(point);

        Assert.False(WhatwgUrl.TryParse($"http://xn--{Punycode.Encode(letter)}.com/", out var alone));
        Assert.Null(alone);
        Assert.False(WhatwgUrl.TryParse($"http://xn--{Punycode.Encode($"a{letter}")}/", out var after));
        Assert.Null(after);
        Assert.False(WhatwgUrl.TryParse($"http://ok.xn--{Punycode.Encode($"{letter}b")}/", out var second));
        Assert.Null(second);
    }

    [Fact]
    public void Fixtures_RangeFile_HoldsEveryMappedScriptBlockAndEveryLetterBlockOutsideThem()
    {
        string[] required =
        [
            "hebrew",
            "arabic",
            "syriac",
            "arabic-supplement",
            "thaana",
            "nko",
            "arabic-extended-a",
            "devanagari",
            "thai",
            "hebrew-presentation-forms",
            "arabic-presentation-forms-a",
            "arabic-presentation-forms-b",
        ];

        Assert.Equal(
            required.Concat(OutsideMappedBlocks).Order(StringComparer.Ordinal),
            RangeBlocks.Select(data => (string)data.Data).Order(StringComparer.Ordinal)
        );
    }

    [Fact]
    public void IdnaTable_KeptLetters_EqualTheCodePointsBunKeepsUnchangedAfterLowercasing()
    {
        using var document = DaemonFixtures.Load(LetterFile);
        var kept = new HashSet<int>();
        foreach (var range in document.RootElement.GetProperty("ranges").EnumerateArray())
        {
            for (var point = range[0].GetInt32(); point <= range[1].GetInt32(); point++)
                kept.Add(point);
        }
        var mismatches = new List<string>();

        for (var point = 0x80; point <= 0x10FFFF; point++)
        {
            if (point is >= 0xD800 and <= 0xDFFF || IdnaTable.IsInMappedBlock(point))
                continue;
            if (IdnaTable.IsKeptLetter(point) != kept.Contains(point))
                mismatches.Add(point.ToString("X4"));
        }

        Assert.NotEmpty(kept);
        Assert.Empty(mismatches);
    }

    [Fact]
    public void TryParse_EveryKeptLetter_GivesTheHostnameOfItsBunLowercaseForm()
    {
        using var document = DaemonFixtures.Load(LetterFile);
        var lowered = document.RootElement.GetProperty("lowered").EnumerateArray().ToDictionary(pair => pair[0].GetInt32(), pair => pair[1].GetInt32());
        var mismatches = new List<string>();

        foreach (var range in document.RootElement.GetProperty("ranges").EnumerateArray())
        {
            for (var point = range[0].GetInt32(); point <= range[1].GetInt32(); point++)
            {
                var lower = char.ConvertFromUtf32(lowered.GetValueOrDefault(point, point));
                var expected = lower[0] < 0x80 ? lower : $"xn--{Punycode.Encode(lower)}";
                if (!WhatwgUrl.TryParse($"http://{char.ConvertFromUtf32(point)}/", out var url) || url.Hostname != expected)
                    mismatches.Add(point.ToString("X4"));
            }
        }

        Assert.Empty(mismatches);
    }

    [Fact]
    public void Punycode_ArabicLabel_DecodesToTheArabicStringAndEncodesBack()
    {
        const string arabic = "\u0645\u062b\u0627\u0644";

        Assert.True(Punycode.TryDecode("mgbh0fb", out var decoded));

        Assert.Equal(arabic, decoded);
        Assert.Equal("mgbh0fb", Punycode.Encode(arabic));
    }

    [Fact]
    public void TryParse_ArabicHostAndItsPunycodeForm_GiveTheSameHref()
    {
        Assert.True(WhatwgUrl.TryParse("https://\u0645\u062b\u0627\u0644.\u0625\u062e\u062a\u0628\u0627\u0631/", out var unicode));
        Assert.True(WhatwgUrl.TryParse("https://xn--mgbh0fb.xn--kgbechtv/", out var ascii));

        Assert.Equal("https://xn--mgbh0fb.xn--kgbechtv/", Assert.IsType<WhatwgUrl>(unicode).Href);
        Assert.Equal(unicode.Href, Assert.IsType<WhatwgUrl>(ascii).Href);
    }

    [Theory]
    [InlineData("xn--k316146o")]
    [InlineData("xn--x416146o")]
    [InlineData("xn--en32g")]
    [InlineData("xn--8016146o")]
    [InlineData("xn--ib9b")]
    [InlineData("xn--zzzzzzzzzzzzzzzzzzzz")]
    [InlineData("xn--999999999999999999")]
    public void TryParse_PunycodeLabelThatOverflowsOrDecodesToANonScalar_IsRefusedWithoutAnException(string label)
    {
        var parsed = true;

        var exception = Record.Exception(() => parsed = WhatwgUrl.TryParse($"http://{label}/", out _));

        Assert.Null(exception);
        Assert.False(parsed);
    }

    private static TheoryData<string> Rows()
    {
        var names = new TheoryData<string>();
        if (!Present())
            return names;
        using var document = DaemonFixtures.Load(UrlFile);
        foreach (var row in document.RootElement.GetProperty("rows").EnumerateArray())
            names.Add(row.GetProperty("name").GetString()!);
        return names;
    }

    private static bool Present()
    {
        try
        {
            using var document = DaemonFixtures.Load(UrlFile);
            return true;
        }
        catch (IOException)
        {
            return false;
        }
    }

    private static TheoryData<string> RangeBlockNames()
    {
        var names = new TheoryData<string>();
        try
        {
            using var document = DaemonFixtures.Load(RangeFile);
            foreach (var block in document.RootElement.GetProperty("blocks").EnumerateArray())
                names.Add(block.GetProperty("name").GetString()!);
        }
        catch (IOException)
        {
        }
        return names;
    }
}

using System.Net;
using System.Text;
using Dg.Phone.Direct.Offer;

namespace Dg.Phone.Tests.Direct.Offer;

public sealed class DirectBodyCodecTests
{
    public static TheoryData<string> GoldenBodies => DirectFixtures.WrapNames("offer", "answer", "close");

    public static TheoryData<string> FilteredCases => DirectFixtures.FilteredNames();

    public static TheoryData<string> RefusedBodies => DirectFixtures.RefusedNames();

    private static string Valid(string extra = "") =>
        $$"""{"v":1,"op":"offer","sid":"{{new string('a', 32)}}","exp":1800000600,"fp":"{{new string('b', 64)}}","cand":[]{{extra}}}""";

    [Theory]
    [MemberData(nameof(GoldenBodies))]
    public void Encode_ParsedGoldenBody_EqualsTheGoldenBytes(string name)
    {
        var golden = DirectFixtures.Body(name);

        var parsed = DirectBodyCodec.Parse(golden);

        Assert.True(parsed.IsOk);
        Assert.Equal(golden, DirectBodyCodec.Encode(parsed.Body!));
    }

    public static TheoryData<string> UnsendableBodies =>
        ["too-many-candidates", "short-sid", "upper-sid", "bad-fp", "negative-t0", "loopback-candidate", "port-zero"];

    [Theory]
    [MemberData(nameof(UnsendableBodies))]
    public void Encode_BodyThatAPeerRefuses_Throws(string name)
    {
        var good = DirectBodyCodec.Parse(DirectFixtures.Body("offer")).Body!;
        var body = name switch
        {
            "too-many-candidates" => good with { Candidates = [.. Enumerable.Repeat(good.Candidates[0], 9)] },
            "short-sid" => good with { Sid = "abcd" },
            "upper-sid" => good with { Sid = good.Sid.ToUpperInvariant() + "AB" },
            "bad-fp" => good with { Fp = "abcd" },
            "negative-t0" => good with { T0 = -1 },
            "loopback-candidate" => good with { Candidates = [CandidateAt("127.0.0.1:4040")] },
            "port-zero" => good with { Candidates = [CandidateAt("10.0.0.5:0")] },
            _ => throw new ArgumentOutOfRangeException(nameof(name)),
        };

        var error = Assert.Throws<ArgumentException>(() => DirectBodyCodec.Encode(body));

        Assert.Equal("body", error.ParamName);
        Assert.DoesNotContain(good.Sid, error.Message);
    }

    [Fact]
    public void Encode_EightCandidates_RoundTrips()
    {
        var good = DirectBodyCodec.Parse(DirectFixtures.Body("offer")).Body!;
        var body = good with { Candidates = [.. Enumerable.Repeat(good.Candidates[1], 8)] };

        var again = DirectBodyCodec.Parse(DirectBodyCodec.Encode(body)).Body!;

        Assert.Equal(body.Candidates, again.Candidates);
    }

    private static DirectCandidate CandidateAt(string endpoint) =>
        new(DirectTransport.Tcp, DirectKind.Lan, IPEndPoint.Parse(endpoint));

    [Fact]
    public void Parse_GoldenOffer_ReadsEveryField()
    {
        var body = DirectBodyCodec.Parse(DirectFixtures.Body("offer")).Body!;

        Assert.Equal(DirectOp.Offer, body.Op);
        Assert.Equal(32, body.Sid.Length);
        Assert.Equal(DirectFixtures.BaseAt() + 600, body.Exp);
        Assert.Null(body.T0);
        Assert.Equal(
            [DirectKind.Lan, DirectKind.V6, DirectKind.Srflx, DirectKind.Guess, DirectKind.Map],
            body.Candidates.Select(c => c.Kind)
        );
        Assert.Equal(IPEndPoint.Parse("[2001:db8::5]:4040"), body.Candidates[1].Endpoint);
    }

    [Fact]
    public void Parse_GoldenAnswer_CarriesTheStartTime()
    {
        var body = DirectBodyCodec.Parse(DirectFixtures.Body("answer")).Body!;

        Assert.Equal(DirectOp.Answer, body.Op);
        Assert.Equal((DirectFixtures.BaseAt() + 5) * 1000, body.T0);
        Assert.Equal(2, body.Candidates.Count);
    }

    [Theory]
    [MemberData(nameof(RefusedBodies))]
    public void Parse_RefusedBody_ReturnsTheNamedStatusAndNoBody(string name)
    {
        var row = DirectFixtures.Refused(name);

        var parsed = DirectBodyCodec.Parse(row.Text("body"));

        Assert.Equal(row.Text("status"), StatusName(parsed.Status));
        Assert.Null(parsed.Body);
    }

    [Theory]
    [MemberData(nameof(FilteredCases))]
    public void Parse_CandidatesWithUnsafeAddressesOrUnknownKinds_KeepsOnlyTheUsableOnes(string name)
    {
        var filtered = DirectFixtures.Filtered(name);

        var parsed = DirectBodyCodec.Parse(filtered.Text("body"));

        Assert.True(parsed.IsOk);
        Assert.Equal(
            filtered.GetProperty("kept").EnumerateArray().Select(a => a.GetString()),
            parsed.Body!.Candidates.Select(c => DirectAddress.Format(c.Endpoint))
        );
    }

    [Fact]
    public void Parse_UnknownTransportOrKind_SkipsThatCandidateAndKeepsTheRest()
    {
        var body = Valid().Replace(
            "\"cand\":[]",
            """
            "cand":[{"tr":"udp","k":"lan","a":"10.0.0.1:1"},{"tr":"tcp","k":"mesh","a":"10.0.0.2:2"},{"tr":"tcp","k":"lan","a":"10.0.0.3:3"}]
            """
        );

        var parsed = DirectBodyCodec.Parse(body);

        Assert.Equal(
            ["10.0.0.3:3"],
            parsed.Body!.Candidates.Select(c => DirectAddress.Format(c.Endpoint))
        );
    }

    [Fact]
    public void Parse_EightCandidates_IsAccepted()
    {
        var item = """{"tr":"tcp","k":"lan","a":"10.0.0.1:1"}""";
        var body = Valid().Replace("\"cand\":[]", $"\"cand\":[{string.Join(',', Enumerable.Repeat(item, 8))}]");

        Assert.Equal(8, DirectBodyCodec.Parse(body).Body!.Candidates.Count);
    }

    [Fact]
    public void Parse_UnknownVersionWithOtherFieldsBroken_IsStillUnknownVersion()
    {
        var parsed = DirectBodyCodec.Parse("""{"v":9,"op":"zzz","sid":1}""");

        Assert.Equal(DirectParseStatus.UnknownVersion, parsed.Status);
    }

    [Fact]
    public void Parse_CandidateWithADuplicateField_IsSkipped()
    {
        var body = Valid().Replace(
            "\"cand\":[]",
            "\"cand\":[{\"tr\":\"tcp\",\"tr\":null,\"k\":\"lan\",\"a\":\"10.0.0.1:1\"},{\"tr\":\"tcp\",\"k\":\"lan\",\"a\":\"10.0.0.2:2\"}]"
        );

        Assert.Equal(
            ["10.0.0.2:2"],
            DirectBodyCodec.Parse(body).Body!.Candidates.Select(c => DirectAddress.Format(c.Endpoint))
        );
    }

    [Theory]
    [InlineData("\"1\"")]
    [InlineData("null")]
    [InlineData("1.5")]
    [InlineData("true")]
    public void Parse_VersionThatIsNotAnInteger_IsMalformedNotUnknown(string version) =>
        Assert.Equal(
            DirectParseStatus.Malformed,
            DirectBodyCodec.Parse($$"""{"v":{{version}},"op":"offer"}""").Status
        );

    [Fact]
    public void Parse_UnknownFields_AreIgnored()
    {
        Assert.True(DirectBodyCodec.Parse(Valid(""","note":{"x":[1]},"n":null""")).IsOk);
    }

    [Fact]
    public void Parse_BodyAtTheCharacterLimit_IsAcceptedAndOneOverIsTooLarge()
    {
        var shell = Valid(",\"pad\":\"\"");
        var pad = new string('p', DirectBodyCodec.MaxChars - shell.Length);
        var atLimit = Valid($",\"pad\":\"{pad}\"");

        Assert.Equal(DirectBodyCodec.MaxChars, atLimit.Length);
        Assert.True(DirectBodyCodec.Parse(atLimit).IsOk);
        Assert.Equal(
            DirectParseStatus.TooLarge,
            DirectBodyCodec.Parse(Valid($",\"pad\":\"{pad}p\"")).Status
        );
    }

    [Fact]
    public void Parse_NestingAtTheDepthLimit_IsAcceptedAndOneDeeperIsMalformed()
    {
        Assert.True(DirectBodyCodec.Parse(Valid(""","x":[[[]]]""")).IsOk);
        Assert.Equal(
            DirectParseStatus.Malformed,
            DirectBodyCodec.Parse(Valid(""","x":[[[[]]]]""")).Status
        );
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("null")]
    [InlineData("{")]
    public void Parse_NoBody_IsMalformed(string? body) =>
        Assert.Equal(DirectParseStatus.Malformed, DirectBodyCodec.Parse(body).Status);

    [Theory]
    [InlineData("127.0.0.1:1")]
    [InlineData("[::1]:1")]
    [InlineData("[::ffff:127.0.0.1]:1")]
    [InlineData("169.254.0.1:1")]
    [InlineData("[fe80::1]:1")]
    [InlineData("[febf::1]:1")]
    [InlineData("224.0.0.1:1")]
    [InlineData("239.255.255.250:1")]
    [InlineData("[ff02::1]:1")]
    [InlineData("0.0.0.0:1")]
    [InlineData("[::]:1")]
    [InlineData("[::ffff:0.0.0.0]:1")]
    [InlineData("[::10.0.0.1]:1")]
    [InlineData("[::ffff:0:10.0.0.1]:1")]
    [InlineData("[64:ff9b::10.0.0.1]:1")]
    [InlineData("[64:ff9b:1::5]:1")]
    [InlineData("[64:ff9b:1:ffff::5]:1")]
    [InlineData("[2002:a00:1::1]:1")]
    [InlineData("[fec0::1]:1")]
    [InlineData("[feff::1]:1")]
    [InlineData("[[2001:db8::5]:80]:1")]
    [InlineData("[2001:db8::5]:80]:1")]
    [InlineData("010.0.0.1:1")]
    [InlineData("10.0.0.01:1")]
    [InlineData("10.1:1")]
    [InlineData("0x0a.0.0.1:1")]
    [InlineData("167772161:1")]
    [InlineData("256.0.0.1:1")]
    [InlineData("[::ffff:010.0.0.1]:1")]
    [InlineData("10.0.0.1:0")]
    [InlineData("10.0.0.1:99999")]
    [InlineData("10.0.0.1")]
    [InlineData("[10.0.0.1]:1")]
    [InlineData("2001:db8::1:1")]
    [InlineData("host.example:1")]
    [InlineData("[fe80::1%eth0]:1")]
    public void TryParse_UnsafeOrMalformedAddress_IsRefused(string address) =>
        Assert.False(DirectAddress.TryParse(address, out _));

    [Theory]
    [InlineData("10.0.0.1:1")]
    [InlineData("192.168.1.9:65535")]
    [InlineData("198.51.100.7:50123")]
    [InlineData("[2001:db8::5]:4040")]
    [InlineData("[fd00::5]:4040")]
    public void TryParse_RoutableAddress_IsAccepted(string address)
    {
        Assert.True(DirectAddress.TryParse(address, out var endpoint));
        Assert.Equal(address, DirectAddress.Format(endpoint));
    }

    [Fact]
    public void Parse_TenThousandRandomBodies_AlwaysReturnsAResultAndNeverThrows()
    {
        var random = new Random(25019);
        var golden = new[] { "offer", "answer", "close" }.Select(DirectFixtures.Body).ToArray();
        var accepted = 0;

        for (var i = 0; i < 10_000; i++)
        {
            var body = RandomBody(random, golden, i);

            var parsed = Record.Exception(() => DirectBodyCodec.Parse(body));

            Assert.Null(parsed);
            var result = DirectBodyCodec.Parse(body);
            if (!result.IsOk)
            {
                Assert.Null(result.Body);
                continue;
            }
            accepted++;
            AssertSafe(result.Body!);
        }
        Assert.True(accepted > 100);
    }

    private static string RandomBody(Random random, string[] golden, int index)
    {
        const string Alphabet = "{}[]\",:\\ 0123456789abcdefvopsidxpt.-+eE\u00e9\ud83d\ude00nulltruefalse";
        switch (index % 5)
        {
            case 0:
                return new string(
                    Enumerable.Range(0, random.Next(0, 300)).Select(_ => Alphabet[random.Next(Alphabet.Length)]).ToArray()
                );
            case 1:
                return new string(
                    Enumerable.Range(0, random.Next(0, 5000)).Select(_ => (char)random.Next(0, 0xffff)).ToArray()
                );
            case 2:
                return Mutate(random, golden[random.Next(golden.Length)], random.Next(1, 6));
            case 4:
                return Splice(random, golden[random.Next(golden.Length)]);
            default:
                var builder = new StringBuilder(golden[random.Next(golden.Length)]);
                var depth = random.Next(1, 40);
                builder.Insert(builder.Length - 1, "," + string.Concat(Enumerable.Repeat("\"x\":[", depth)) + string.Concat(Enumerable.Repeat("]", depth)));
                return builder.ToString();
        }
    }

    public static string Splice(Random random, string source)
    {
        string[] escapes = ["\\ud800", "\\udc00", "\\udbff", "\\udfff", "\\ud83d\\ude00", "\\u0000", "\\ud800\\ud800"];
        var builder = new StringBuilder(source);
        for (var i = random.Next(1, 4); i > 0; i--)
        {
            var quotes = Enumerable.Range(0, builder.Length).Where(at => builder[at] == '"').ToArray();
            builder.Insert(quotes[random.Next(quotes.Length)] + 1, escapes[random.Next(escapes.Length)]);
        }
        return builder.ToString();
    }

    private static string Mutate(Random random, string source, int edits)
    {
        var builder = new StringBuilder(source);
        for (var i = 0; i < edits && builder.Length > 0; i++)
        {
            var at = random.Next(builder.Length);
            switch (random.Next(4))
            {
                case 0:
                    builder.Remove(at, 1);
                    break;
                case 1:
                    builder[at] = (char)random.Next(32, 127);
                    break;
                case 2:
                    builder.Insert(at, "{}[]\":,"[random.Next(7)]);
                    break;
                default:
                    builder.Length = at;
                    break;
            }
        }
        return builder.ToString();
    }

    private static void AssertSafe(DirectBody body)
    {
        Assert.True(body.Candidates.Count <= DirectBodyCodec.MaxCandidates);
        Assert.Matches("^[0-9a-f]{16,64}$", body.Sid);
        Assert.Matches("^[0-9a-f]{64}$", body.Fp);
        Assert.All(body.Candidates, c => Assert.False(IsRefusedByPrefix(c.Endpoint.Address)));
        var again = DirectBodyCodec.Parse(DirectBodyCodec.Encode(body));
        Assert.Equal(DirectBodyCodec.Encode(body), DirectBodyCodec.Encode(again.Body!));
    }

    private static readonly (string Prefix, int Bits)[] Refused =
    [
        ("0.0.0.0", 8),
        ("127.0.0.0", 8),
        ("169.254.0.0", 16),
        ("224.0.0.0", 4),
        ("240.0.0.0", 4),
        ("::", 96),
        ("::ffff:0:0:0", 96),
        ("::ffff:0.0.0.0", 104),
        ("::ffff:127.0.0.0", 104),
        ("::ffff:169.254.0.0", 112),
        ("::ffff:224.0.0.0", 100),
        ("64:ff9b::", 96),
        ("64:ff9b:1::", 48),
        ("2002::", 16),
        ("fe80::", 10),
        ("fec0::", 10),
        ("ff00::", 8),
    ];

    private static bool IsRefusedByPrefix(IPAddress address)
    {
        var bytes = address.GetAddressBytes();
        foreach (var (prefix, bits) in Refused)
        {
            var net = IPAddress.Parse(prefix).GetAddressBytes();
            if (net.Length != bytes.Length)
                continue;
            var whole = bits / 8;
            var rest = bits % 8;
            var same = bytes.AsSpan(0, whole).SequenceEqual(net.AsSpan(0, whole));
            if (same && (rest == 0 || ((bytes[whole] ^ net[whole]) >> (8 - rest)) == 0))
                return true;
        }
        return false;
    }

    private static string StatusName(DirectParseStatus status) =>
        status switch
        {
            DirectParseStatus.TooLarge => "too-large",
            DirectParseStatus.Malformed => "malformed",
            DirectParseStatus.UnknownVersion => "unknown-version",
            DirectParseStatus.BadSid => "bad-sid",
            DirectParseStatus.BadFp => "bad-fp",
            DirectParseStatus.TooManyCandidates => "too-many-candidates",
            _ => status.ToString(),
        };
}

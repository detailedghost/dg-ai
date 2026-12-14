using System.Text;
using System.Text.Json;
using Dg.Daemon.Tests.Rig;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

public sealed class PwExtCliRequestTests
{
    private const int PayloadBytes = 8 * 1024 * 1024;
    private const string Head = """{"type":"cli-pw-ext-request","requestId":"r1","request":""";
    private const string Tail = ""","timeoutMs":30000,"protocolVersion":1}""";

    private static readonly string[] CliRelayRows =
    [
        "invalid/cli-pw-ext-cancel-unknown-field",
        "invalid/cli-pw-ext-cancel-wrong-type",
        "invalid/cli-pw-ext-phi-sites-bad-key",
        "invalid/cli-pw-ext-unknown-field",
        "valid/cli-pw-ext-cancel",
        "valid/cli-pw-ext-request",
        "valid/cli-pw-ext-request-phi-sites",
    ];

    public static TheoryData<string> RelayRows() => [.. CliRelayRows];

    public static TheoryData<string, string> RequestRows() =>
        PwExtFixtures.Names("pw-ext", PwExtFixtures.PwExtFiles, row => row.Primary == "pw-ext-format/validatePwExtRequest");

    public static TheoryData<string> EdgeRequests() =>
        [
            """{"verb":"reload","2":1,"1":2,"zzz":1}""",
            """{"verb":"reload","zzz":1,"2":1}""",
            """{"verb":"reload","verb":"nope"}""",
            """{"verb":"nope","verb":"reload"}""",
            """{"verb":"reload","tabId":null}""",
            """{"verb":"select","tabId":1e400}""",
            """{"verb":"select","tabId":9007199254740992}""",
            """{"verb":"select","tabId":9007199254740991}""",
            """{"verb":"select","tabId":1.0}""",
            """{"verb":"select","tabId":1.5}""",
            $$$"""{"verb":"fill","target":"#a","value":"{{{new string('a', PwExtLimits.MaxValueBytes)}}}"}""",
            $$$"""{"verb":"fill","target":"#a","value":"{{{new string('a', PwExtLimits.MaxValueBytes + 1)}}}"}""",
            HeaderRequest(PwExtLimits.MaxValueBytes - 3),
            HeaderRequest(PwExtLimits.MaxValueBytes - 2),
            $$$"""{"verb":"fill","target":"{{{new string('a', PwExtLimits.MaxTargetBytes - 3)}}}\ud800","value":"x"}""",
            $$$"""{"verb":"fill","target":"{{{new string('a', PwExtLimits.MaxTargetBytes - 2)}}}\ud800","value":"x"}""",
        ];

    private static string HeaderRequest(int padding) =>
        $$"""{"verb":"fetch","url":"/x","headers":[["X-A","\ud800{{new string('a', padding)}}"]]}""";

    private static string RowPath(string row) =>
        Path.Combine(RepoPaths.Combine("pkg", "common", "fixtures", "relay", row[..row.IndexOf('/', StringComparison.Ordinal)]), $"{row[(row.IndexOf('/', StringComparison.Ordinal) + 1)..]}.json");

    private static byte[] Wrap(ReadOnlySpan<byte> request) => [.. Encoding.UTF8.GetBytes(Head), .. request, .. Encoding.UTF8.GetBytes(Tail)];

    [Theory]
    [MemberData(nameof(RelayRows))]
    public void ValidateCliRequest_PwExtRowOfTheRelayFixtures_GivesTheListedVerdictAndTheRequestRange(string row)
    {
        using var document = JsonDocument.Parse(File.ReadAllText(RowPath(row)));
        var frame = Encoding.UTF8.GetBytes(document.RootElement.GetProperty("frame").GetRawText());
        var cancel = document.RootElement.GetProperty("validator").GetString() == "cli-cancel:pw-ext";

        var result = cancel ? PwExtFormat.ValidateCliCancel(frame) : PwExtFormat.ValidateCliRequest(frame);

        if (row.StartsWith("invalid/", StringComparison.Ordinal))
        {
            Assert.False(result.IsOk, row);
            Assert.Equal(document.RootElement.GetProperty("error").GetString(), result.Error);
            return;
        }
        Assert.True(result.IsOk, result.Error);
        if (cancel)
            return;
        using var parsed = JsonDocument.Parse(frame);
        Assert.Equal(parsed.RootElement.GetProperty("request").GetRawText(), Encoding.UTF8.GetString(frame.AsSpan()[result.Value]));
    }

    [Theory]
    [MemberData(nameof(RequestRows))]
    public void ValidateCliRequest_RequestRowOfTheFixtures_GivesTheErrorOfTheRequestValidatorAndTheRequestBytes(string file, string name)
    {
        var request = PwExtFixtures.InputBytes(PwExtFixtures.Row("pw-ext", file, name));
        var expected = PwExtFormat.ValidateRequest(request);
        var frame = Wrap(request);

        var result = PwExtFormat.ValidateCliRequest(frame);

        if (expected.Error is { } error && error.EndsWith("is not valid JSON", StringComparison.Ordinal))
        {
            Assert.False(result.IsOk);
            Assert.EndsWith("is not valid JSON", result.Error, StringComparison.Ordinal);
            return;
        }
        Assert.Equal(expected.IsOk, result.IsOk);
        Assert.Equal(expected.Error, result.Error);
        if (result.IsOk)
            Assert.Equal(request.ToArray(), frame.AsSpan()[result.Value].ToArray());
    }

    [Theory]
    [MemberData(nameof(EdgeRequests))]
    public void ValidateCliRequest_EdgeRequest_GivesTheErrorOfTheRequestValidatorAndTheRequestBytes(string request)
    {
        var bytes = Encoding.UTF8.GetBytes(request);
        var expected = PwExtFormat.ValidateRequest(bytes);
        var frame = Wrap(bytes);

        var result = PwExtFormat.ValidateCliRequest(frame);

        Assert.Equal(expected.IsOk, result.IsOk);
        Assert.Equal(expected.Error, result.Error);
        if (result.IsOk)
            Assert.Equal(request, Encoding.UTF8.GetString(frame.AsSpan()[result.Value]));
    }

    [Fact]
    public void ValidateCliRequest_HeaderByteLimitWithALoneSurrogate_AcceptsTheLimitAndRefusesOneOver()
    {
        var atLimit = PwExtFormat.ValidateCliRequest(Wrap(Encoding.UTF8.GetBytes(HeaderRequest(PwExtLimits.MaxValueBytes - 3))));
        var oneOver = PwExtFormat.ValidateCliRequest(Wrap(Encoding.UTF8.GetBytes(HeaderRequest(PwExtLimits.MaxValueBytes - 2))));

        Assert.True(atLimit.IsOk, atLimit.Error);
        Assert.False(oneOver.IsOk);
        Assert.DoesNotContain("aaaa", oneOver.Error, StringComparison.Ordinal);
    }

    [Fact]
    public void ValidateCliRequest_RequestWithWhitespaceAndEscapes_GivesTheExactBytesOfTheMember()
    {
        const string request = """{ "verb" : "fill",  "target":"#a\"b" ,"value" :"x\\y\né😀" }""";
        var prefix = " \n{\"type\":\"cli-pw-ext-request\" ,\"requestId\":\"r1\", \"request\" :\t";
        var suffix = " ,\"protocolVersion\":1}\r\n";
        var frame = Encoding.UTF8.GetBytes(prefix + request + suffix);

        var result = PwExtFormat.ValidateCliRequest(frame);

        Assert.True(result.IsOk, result.Error);
        Assert.Equal(request, Encoding.UTF8.GetString(frame.AsSpan()[result.Value]));
        Assert.Equal(Encoding.UTF8.GetByteCount(prefix), result.Value.Start.Value);
        Assert.Equal(Encoding.UTF8.GetByteCount(prefix + request), result.Value.End.Value);
    }

    [Theory]
    [InlineData("""{"verb":"fill","target":"#a","value":""", "pw-ext request.value exceeds 4096 bytes")]
    [InlineData("""{"verb":"eval","expression":""", "pw-ext page request.expression is too long")]
    public void ValidateCliRequest_MultiMegabyteString_AllocatesFarLessThanThePayload(string head, string error)
    {
        var text = new byte[PayloadBytes];
        text.AsSpan().Fill((byte)'a');
        byte[] frame = [.. Encoding.UTF8.GetBytes(Head), .. Encoding.UTF8.GetBytes(head), .. "\""u8, .. text, .. "\"}"u8, .. Encoding.UTF8.GetBytes(Tail)];
        PwExtFormat.ValidateCliRequest(frame);

        var before = GC.GetAllocatedBytesForCurrentThread();
        var result = PwExtFormat.ValidateCliRequest(frame);
        var allocated = GC.GetAllocatedBytesForCurrentThread() - before;

        Assert.Equal(error, result.Error);
        Assert.True(allocated < PayloadBytes / 64, $"the validator allocated {allocated} bytes for a {PayloadBytes} byte string");
    }

    [Fact]
    public void ValidateCliRequest_RequestUrlThatOverflowsPunycode_FailsWithoutThrowing()
    {
        var frame = Wrap("""{"verb":"open","url":"http://xn--k316146o/"}"""u8);

        var exception = Record.Exception(() => PwExtFormat.ValidateCliRequest(frame));
        var result = PwExtFormat.ValidateCliRequest(frame);

        Assert.Null(exception);
        Assert.False(result.IsOk);
        Assert.Equal("pw-ext request.url must be an http or https URL", result.Error);
    }

    [Fact]
    public void ValidateCliRequest_RequestUrlWithAnArabicHost_IsAcceptedAndKeepsItsBytes()
    {
        const string request = """{"verb":"open","url":"https://مثال.إختبار/a"}""";
        var frame = Wrap(Encoding.UTF8.GetBytes(request));

        var result = PwExtFormat.ValidateCliRequest(frame);

        Assert.True(result.IsOk, result.Error);
        Assert.Equal(request, Encoding.UTF8.GetString(frame.AsSpan()[result.Value]));
    }
}

using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Wire;
using Dg.Tests.Shared;

namespace Dg.Daemon.Tests.Wire;

public sealed class ProtoFormatTests
{
    private const string IdentifierError =
        "{0} must match ^[A-Za-z0-9][A-Za-z0-9_-]{{0,127}}$ (1-128 letters, digits, underscores, or hyphens; starts alphanumeric)";

    private const string PreviewPrefix = "data:image/png;base64,";

    public static TheoryData<string, string> TimeoutRewrites { get; } =
        new()
        {
            { "https://Example.COM/a#_proto=x", "https://example.com/a" },
            { "https://example.com:443/a#h", "https://example.com/a" },
            { "http://example.com:80/a?q=1#h", "http://example.com/a?q=1" },
            { "https://example.com:8443/a#h", "https://example.com:8443/a" },
            { "http://[::1]:8080/a#h", "http://[::1]:8080/a" },
            { "https://example.com/a%2Fb%20c#h", "https://example.com/a%2Fb%20c" },
            { "https://example.com/%7euser#h", "https://example.com/%7euser" },
            { "https://example.com/a b#h", "https://example.com/a%20b" },
            { "HTTP://EXAMPLE.com/A/../B#h", "http://example.com/B" },
            { "https://EXAMPLE.com", "https://example.com/" },
            { "https://example.com/a#", "https://example.com/a" },
            { "ftp://example.com/a#h", "ftp://example.com/a" },
            { "javascript:alert(1)#h", "javascript:alert(1)" },
            { "not a url#h", "not a url" },
            { "garbage", "garbage" },
            { "", "" },
        };

    public static TheoryData<string> AcceptedMarkedUrls { get; } =
        [
            "https://Example.COM/a#_proto=x",
            "https://example.com:443/a#h",
            "http://example.com:80/a?q=1#h",
            "http://[::1]:8080/a#h",
            "https://example.com/a%2Fb%20c#h",
            "https://example.com/%7euser#h",
            "https://example.com/a b#h",
            "HTTP://EXAMPLE.com/A/../B#h",
            "https://EXAMPLE.com",
            "https://example.com/a#",
            " https://e.com",
            "https://e.com\n",
        ];

    public static TheoryData<string> RefusedMarkedUrls { get; } =
        [
            "ftp://example.com/a#h",
            "ftp://EXAMPLE.com:21/a#h",
            "javascript:alert(1)#h",
            "not a url#h",
            "https://",
            "file:///etc/passwd",
            "data:text/html,x",
        ];

    public static TheoryData<string, string> TimeoutRefusals { get; } =
        new()
        {
            { "0", "proto cli request.timeoutMs must be between 1 and 900000" },
            { "-1", "proto cli request.timeoutMs must be between 1 and 900000" },
            { "900001", "proto cli request.timeoutMs must be between 1 and 900000" },
            { "1e400", "proto cli request.timeoutMs must be a finite number" },
            { "-1e400", "proto cli request.timeoutMs must be a finite number" },
            { "\"5\"", "proto cli request.timeoutMs must be a finite number" },
            { "null", "proto cli request.timeoutMs must be a finite number" },
            { "\"900001\"", "proto cli request.timeoutMs must be a finite number" },
        };

    public static TheoryData<string> TimeoutAcceptances { get; } = ["1", "1.5", "900000", "1.0", "0.5"];

    private static JsValue Parse(string json) => JsJson.Parse(Encoding.UTF8.GetBytes(json));

    private static string Request(string members) =>
        $$"""{"type":"cli-proto-request","requestId":"r","phase":"scrape","slug":"s","markedUrl":"https://e.com/a#x"{{members}}}""";

    private static string Request(string name, string rawValue)
    {
        var members = new Dictionary<string, string>
        {
            ["type"] = "\"cli-proto-request\"",
            ["requestId"] = "\"r\"",
            ["phase"] = "\"scrape\"",
            ["slug"] = "\"s\"",
            ["markedUrl"] = "\"https://e.com/a#x\"",
        };
        members[name] = rawValue;
        return "{" + string.Join(",", members.Select(member => $"\"{member.Key}\":{member.Value}")) + "}";
    }

    private static string Verdict(string extra = "") =>
        $$"""{"action":"approve","slug":"s","selectedKey":"k","ts":1{{extra}}}""";

    private static byte[] VerdictData(string previewDataUrl) =>
        Encoding.UTF8.GetBytes($$"""{"kind":"verdict","verdict":{{Verdict()}},"previewDataUrl":"{{previewDataUrl}}"}""");

    private static string Preview(int chars) => PreviewPrefix + new string('A', chars - PreviewPrefix.Length);

    [Theory]
    [MemberData(nameof(TimeoutRewrites))]
    public void MarkedUrlForTimeout_UrlEdgeSet_GivesTheBunString(string markedUrl, string expected)
    {
        Assert.Equal(expected, ProtoFormat.MarkedUrlForTimeout(markedUrl));
    }

    [Fact]
    public void MarkedUrlForTimeout_FragmentWithAnUppercaseHost_DropsTheFragmentAndLowersTheHost()
    {
        var shown = ProtoFormat.MarkedUrlForTimeout("https://Example.COM/app#_proto=demo");

        Assert.Equal("https://example.com/app", shown);
    }

    [Theory]
    [MemberData(nameof(AcceptedMarkedUrls))]
    public void ValidateMarkedUrl_UrlEdgeSetThatBunAccepts_ReturnsTheOriginalString(string markedUrl)
    {
        var result = ProtoFormat.ValidateMarkedUrl(Parse(JsonText(markedUrl)), "p");

        Assert.True(result.IsOk, result.Error);
        Assert.Equal(markedUrl, result.Value);
    }

    [Theory]
    [MemberData(nameof(RefusedMarkedUrls))]
    public void ValidateMarkedUrl_NonHttpSchemeOrUnparseableUrl_FailsWithTheBunText(string markedUrl)
    {
        var result = ProtoFormat.ValidateMarkedUrl(Parse(JsonText(markedUrl)), "p");

        Assert.False(result.IsOk);
        Assert.Equal("p must be an http(s) URL", result.Error);
    }

    [Theory]
    [InlineData("\"\"")]
    [InlineData("5")]
    [InlineData("null")]
    public void ValidateMarkedUrl_EmptyOrNonString_FailsWithTheNonEmptyStringText(string json)
    {
        var result = ProtoFormat.ValidateMarkedUrl(Parse(json), "p");

        Assert.False(result.IsOk);
        Assert.Equal("p must be a non-empty string", result.Error);
    }

    [Fact]
    public void ValidateMarkedUrl_Absent_FailsWithTheNonEmptyStringText()
    {
        var result = ProtoFormat.ValidateMarkedUrl(null, "p");

        Assert.False(result.IsOk);
        Assert.Equal("p must be a non-empty string", result.Error);
    }

    [Fact]
    public void ValidateMarkedUrl_LengthAtTheMarkerLimitPassesAndOneOverFails()
    {
        var at = "https://e.com/" + new string('a', ProtoFormat.MarkedUrlMaxLength - "https://e.com/".Length);
        var over = at + "a";

        var accepted = ProtoFormat.ValidateMarkedUrl(Parse(JsonText(at)), "p");
        var refused = ProtoFormat.ValidateMarkedUrl(Parse(JsonText(over)), "p");

        Assert.Equal(32_256, ProtoFormat.MarkedUrlMaxLength);
        Assert.True(accepted.IsOk, accepted.Error);
        Assert.Equal("p exceeds the marker URL limit", refused.Error);
    }

    [Fact]
    public void ValidateCliRequest_MinimalRequest_IsAcceptedAndKeepsItsMembers()
    {
        var result = ProtoFormat.ValidateCliRequest(Parse(Request(string.Empty)));

        Assert.True(result.IsOk, result.Error);
        Assert.Equal("r", result.Value.RequestId);
        Assert.Equal("scrape", result.Value.Phase);
        Assert.Equal("s", result.Value.Slug);
        Assert.Equal("https://e.com/a#x", result.Value.MarkedUrl);
        Assert.Null(result.Value.TimeoutMs);
    }

    [Fact]
    public void ValidateCliRequest_UrlWithAFragmentAndAnUppercaseHost_KeepsTheStringAndTimesOutWithTheBunText()
    {
        var url = "https://Example.COM/app#_proto=demo";

        var result = ProtoFormat.ValidateCliRequest(Parse(Request("markedUrl", JsonText(url))));

        Assert.True(result.IsOk, result.Error);
        Assert.Equal(url, result.Value.MarkedUrl);
        Assert.Equal("https://example.com/app", ProtoFormat.MarkedUrlForTimeout(result.Value.MarkedUrl));
    }

    [Theory]
    [MemberData(nameof(TimeoutRefusals))]
    public void ValidateCliRequest_TimeoutMsOutOfRange_FailsWithTheBunText(string rawTimeout, string expected)
    {
        var result = ProtoFormat.ValidateCliRequest(Parse(Request($",\"timeoutMs\":{rawTimeout}")));

        Assert.False(result.IsOk);
        Assert.Equal(expected, result.Error);
    }

    [Theory]
    [MemberData(nameof(TimeoutAcceptances))]
    public void ValidateCliRequest_TimeoutMsInsideTheRange_IsAccepted(string rawTimeout)
    {
        var result = ProtoFormat.ValidateCliRequest(Parse(Request($",\"timeoutMs\":{rawTimeout}")));

        Assert.True(result.IsOk, result.Error);
    }

    [Theory]
    [InlineData(1, true)]
    [InlineData(127, true)]
    [InlineData(128, true)]
    [InlineData(129, false)]
    [InlineData(0, false)]
    public void ValidateCliRequest_SlugLengthAroundTheIdentifierLimit_GivesTheBunResult(int length, bool accepted)
    {
        var result = ProtoFormat.ValidateCliRequest(Parse(Request("slug", JsonText(new string('a', length)))));

        Assert.Equal(accepted, result.IsOk);
        if (!accepted)
            Assert.Equal(string.Format(IdentifierError, "proto cli request.slug"), result.Error);
    }

    [Theory]
    [InlineData("abc\n")]
    [InlineData("abc\r\n")]
    [InlineData("\nabc")]
    [InlineData("a\u0661")]
    [InlineData("abc\u0661")]
    [InlineData("a\uff11")]
    public void ValidateCliRequest_SlugWithAFinalLineFeedOrNonAsciiDigit_FailsWithTheIdentifierText(string slug)
    {
        var result = ProtoFormat.ValidateCliRequest(Parse(Request("slug", JsonText(slug))));

        Assert.False(result.IsOk);
        Assert.Equal(string.Format(IdentifierError, "proto cli request.slug"), result.Error);
    }

    [Theory]
    [InlineData(128, true)]
    [InlineData(129, false)]
    public void ValidateCliRequest_RequestIdLengthCountsUtf16Units(int length, bool accepted)
    {
        var result = ProtoFormat.ValidateCliRequest(Parse(Request("requestId", JsonText(new string('r', length)))));

        Assert.Equal(accepted, result.IsOk);
        if (!accepted)
            Assert.Equal("proto cli request.requestId exceeds 128 characters", result.Error);
    }

    [Fact]
    public void ValidateCliRequest_RequestIdOf128SupplementaryCharacters_FailsBecauseTheyCountAsTwoUnits()
    {
        var result = ProtoFormat.ValidateCliRequest(Parse(Request("requestId", JsonText(string.Concat(Enumerable.Repeat("\U0001F600", 65))))));

        Assert.Equal("proto cli request.requestId exceeds 128 characters", result.Error);
    }

    [Fact]
    public void ValidateCliRequest_ProtocolVersionOfAnyValue_IsNotChecked()
    {
        var result = ProtoFormat.ValidateCliRequest(Parse(Request(",\"protocolVersion\":2")));

        Assert.True(result.IsOk, result.Error);
    }

    [Fact]
    public void ValidateCliRequest_UnknownField_FailsWithTheFieldNameAfterEveryOtherCheck()
    {
        var unknown = ProtoFormat.ValidateCliRequest(Parse(Request(",\"extra\":1")));
        var both = ProtoFormat.ValidateCliRequest(Parse(Request(",\"extra\":1,\"timeoutMs\":0")));

        Assert.Equal("proto cli request has unknown field \"extra\"", unknown.Error);
        Assert.Equal("proto cli request.timeoutMs must be between 1 and 900000", both.Error);
    }

    [Fact]
    public void ValidateCliRequest_TwoErrors_ReportsThePhaseBeforeTheSlug()
    {
        var json = Request("phase", "\"x\"").Replace("\"slug\":\"s\"", "\"slug\":\"!\"", StringComparison.Ordinal);

        var result = ProtoFormat.ValidateCliRequest(Parse(json));

        Assert.Equal("proto cli request.phase must be \"scrape\" or \"plant\"", result.Error);
    }

    [Theory]
    [InlineData("null", "proto cli request must be an object")]
    [InlineData("[]", "proto cli request must be an object")]
    public void ValidateCliRequest_NotARecord_FailsWithTheBunText(string json, string expected)
    {
        var result = ProtoFormat.ValidateCliRequest(Parse(json));

        Assert.Equal(expected, result.Error);
    }

    [Theory]
    [InlineData(600_000, true)]
    [InlineData(600_001, false)]
    public void ValidateBrowserData_PreviewAtAndOverTheLimit_GivesTheBunResult(int chars, bool accepted)
    {
        var result = ProtoFormat.ValidateBrowserData(VerdictData(Preview(chars)));

        Assert.Equal(accepted, result.IsOk);
        if (!accepted)
            Assert.Equal("proto browser data.previewDataUrl exceeds 600000 characters", result.Error);
    }

    [Theory]
    [InlineData("data:image/png;base64,AB==", true)]
    [InlineData("DATA:IMAGE/JPEG;BASE64,abc", true)]
    [InlineData("data:image/gif;base64,AA", false)]
    [InlineData("data:image/png;base64,A===", false)]
    [InlineData("data:image/png;base64,AB\\n", false)]
    [InlineData("data:image/png;base64,", false)]
    [InlineData("data:image/png;base64,A\\u0661", false)]
    public void ValidateBrowserData_PreviewShape_GivesTheBunVerdict(string previewDataUrl, bool accepted)
    {
        var result = ProtoFormat.ValidateBrowserData(VerdictData(previewDataUrl));

        Assert.Equal(accepted, result.IsOk);
        if (!accepted)
            Assert.Equal("proto browser data.previewDataUrl must be a PNG or JPEG data URL", result.Error);
    }

    [Fact]
    public void ValidateBrowserData_EmptyPreview_FailsWithTheNonEmptyStringText()
    {
        var result = ProtoFormat.ValidateBrowserData(VerdictData(string.Empty));

        Assert.Equal("proto browser data.previewDataUrl must be a non-empty string", result.Error);
    }

    [Fact]
    public void ValidateBrowserData_PreviewOf600000Characters_CountsUtf16UnitsNotBytes()
    {
        var multibyte = PreviewPrefix + new string('A', 600_000 - PreviewPrefix.Length - 1) + "\u00e9";

        var result = ProtoFormat.ValidateBrowserData(VerdictData(multibyte));

        Assert.Equal("proto browser data.previewDataUrl must be a PNG or JPEG data URL", result.Error);
    }

    [Theory]
    [InlineData("""{"kind":"x"}""", "proto browser data.kind must be \"style-guide\" or \"verdict\"")]
    [InlineData("""{}""", "proto browser data.kind must be \"style-guide\" or \"verdict\"")]
    [InlineData("null", "proto browser data must be an object")]
    [InlineData("""{"kind":"style-guide"}""", "style guide must be an object")]
    public void ValidateBrowserData_BadKindOrMissingBody_FailsWithTheBunText(string json, string expected)
    {
        var result = ProtoFormat.ValidateBrowserData(Encoding.UTF8.GetBytes(json));

        Assert.False(result.IsOk);
        Assert.Equal(expected, result.Error);
    }

    [Theory]
    [InlineData("""{"action":"x","slug":"s","selectedKey":"k","ts":1}""", "verdict.action must be \"approve\", \"reject\", or \"tweak\"")]
    [InlineData("""{"action":"approve","slug":"s","selectedKey":"k","ts":1,"feedback":"f"}""", "approve verdicts must not include feedback")]
    [InlineData("""{"action":"reject","slug":"s","selectedKey":"k","ts":1,"notes":"n"}""", "reject verdicts must not include notes")]
    [InlineData("""{"action":"reject","slug":"s","selectedKey":"k","ts":1}""", "reject verdicts must include feedback")]
    [InlineData("""{"action":"tweak","slug":"s","selectedKey":"k","ts":1}""", "verdict.notes must be a non-empty string")]
    [InlineData("""{"action":"tweak","slug":"s","selectedKey":"k","ts":1,"feedback":"f","notes":"n"}""", "tweak verdicts must not include feedback")]
    [InlineData("""{"action":"approve","slug":"s","selectedKey":"k","ts":1e400}""", "verdict.ts must be a finite number")]
    public void ValidateVerdict_BranchOfTheBunValidator_GivesTheBunText(string json, string expected)
    {
        var result = ProtoFormat.ValidateVerdict(Encoding.UTF8.GetBytes(json));

        Assert.False(result.IsOk);
        Assert.Equal(expected, result.Error);
    }

    [Fact]
    public void ValidateVerdict_SlugOfADifferentShape_FailsWithTheIdentifierText()
    {
        var result = ProtoFormat.ValidateVerdict(Encoding.UTF8.GetBytes("""{"action":"approve","slug":"a/b","selectedKey":"k","ts":1}"""));

        Assert.Equal(string.Format(IdentifierError, "verdict.slug"), result.Error);
    }

    [Fact]
    public void ValidateVerdict_ApproveWithNotes_IsAcceptedWhenNotesAreNotEmpty()
    {
        var accepted = ProtoFormat.ValidateVerdict(Encoding.UTF8.GetBytes(Verdict(",\"notes\":\"n\"")));
        var refused = ProtoFormat.ValidateVerdict(Encoding.UTF8.GetBytes(Verdict(",\"notes\":\"\"")));

        Assert.True(accepted.IsOk, accepted.Error);
        Assert.Equal("verdict.notes must be a non-empty string", refused.Error);
    }

    [Theory]
    [InlineData("""{"code":"login-page","message":"m","landedUrl":"u"}""", null)]
    [InlineData("""{"code":"x","message":"m","landedUrl":"u"}""", "proto not-ready error.code must be \"login-page\", \"redirected\", \"http-error\", or \"mount-missing\"")]
    [InlineData("""{"code":"redirected","message":"","landedUrl":"u"}""", "proto not-ready error.message must be a non-empty string")]
    [InlineData("""{"code":"redirected","message":"m","landedUrl":""}""", "proto not-ready error.landedUrl must be a non-empty string")]
    public void ValidateNotReadyError_CodeAndText_GivesTheBunResult(string json, string? expected)
    {
        var result = ProtoFormat.ValidateNotReadyError(Encoding.UTF8.GetBytes(json));

        Assert.Equal(expected, result.Error);
    }

    [Theory]
    [InlineData(2048, 4096, null)]
    [InlineData(2049, 4096, "proto not-ready error.message exceeds 2048 characters")]
    [InlineData(2048, 4097, "proto not-ready error.landedUrl exceeds 4096 characters")]
    public void ValidateNotReadyError_LengthsCountUtf16Units_AtAndOverTheLimit(int message, int landed, string? expected)
    {
        var json = $$"""{"code":"redirected","message":"{{new string('m', message)}}","landedUrl":"{{new string('u', landed)}}"}""";

        var result = ProtoFormat.ValidateNotReadyError(Encoding.UTF8.GetBytes(json));

        Assert.Equal(expected, result.Error);
    }

    [Fact]
    public void ValidateStyleGuide_ControlCountAtAndOverTheLimit_GivesTheBunResult()
    {
        var control = """{"tag":"input","classes":"c"}""";
        string controls(int count) => string.Join(",", Enumerable.Repeat(control, count));

        var at = ProtoFormat.ValidateStyleGuide(StyleGuide($",\"controls\":[{controls(32)}]"));
        var over = ProtoFormat.ValidateStyleGuide(StyleGuide($",\"controls\":[{controls(33)}]"));

        Assert.True(at.IsOk, at.Error);
        Assert.Equal("style guide.controls must contain at most 32 entries", over.Error);
    }

    [Fact]
    public void ValidateStyleGuide_ControlWithAnUnknownTag_FailsWithTheIndexedPath()
    {
        var result = ProtoFormat.ValidateStyleGuide(StyleGuide(",\"controls\":[{\"tag\":\"div\",\"classes\":\"c\"}]"));

        Assert.Equal("style guide.controls[0].tag must be \"input\", \"select\", \"textarea\", or \"button\"", result.Error);
    }

    [Fact]
    public void ValidateStyleGuide_EmptyColors_FailsWithTheNonEmptyArrayText()
    {
        var json = StyleGuideText(string.Empty).Replace("\"colors\":[\"a\"]", "\"colors\":[]", StringComparison.Ordinal);

        var result = ProtoFormat.ValidateStyleGuide(Encoding.UTF8.GetBytes(json));

        Assert.Equal("style guide.tokens.colors must be a non-empty array", result.Error);
    }

    [Fact]
    public void ValidateStyleGuide_ControlsThatAreNotAnArray_FailsWithTheBunText()
    {
        var result = ProtoFormat.ValidateStyleGuide(StyleGuide(",\"controls\":{}"));

        Assert.Equal("style guide.controls must be an array", result.Error);
    }

    [Fact]
    public void Constants_ProtoLimits_HaveTheBunValues()
    {
        Assert.Equal(900_000, ProtoFormat.MaxTimeoutMs);
        Assert.Equal(45_000, ProtoFormat.DefaultScrapeTimeoutMs);
        Assert.Equal(900_000, ProtoFormat.DefaultPlantTimeoutMs);
        Assert.Equal(32_000, ProtoFormat.MarkerUrlMaxLength);
        Assert.Equal(32_256, ProtoFormat.MarkedUrlMaxLength);
        Assert.Equal(600_000, ProtoFormat.PreviewMaxChars);
        Assert.Equal(32, ProtoFormat.StyleGuideMaxControls);
    }

    [Fact]
    public void ValidateFrame_ProgressStatusAtAndOverTheLimit_GivesTheBunResult()
    {
        string Frame(int status) =>
            $$"""{"type":"proto-browser-progress","sessionId":"s","protocolVersion":1,"token":"t","requestId":"r","status":"{{new string('s', status)}}"}""";

        var at = ProtoFormat.ValidateFrame("proto-browser-progress", Encoding.UTF8.GetBytes(Frame(512)), "chat frame");
        var over = ProtoFormat.ValidateFrame("proto-browser-progress", Encoding.UTF8.GetBytes(Frame(513)), "chat frame");

        Assert.True(at.IsOk, at.Error);
        Assert.Equal("r", at.Value.RequestId);
        Assert.Equal("proto progress status exceeds 512 characters", over.Error);
    }

    [Fact]
    public void ValidateFrame_ResultWithBothErrorAndNotReady_FailsWithTheExactlyOneText()
    {
        var json = """{"type":"proto-browser-result","sessionId":"s","protocolVersion":1,"token":"t","requestId":"r","ok":false,"error":"e","notReady":{"code":"redirected","message":"m","landedUrl":"u"}}""";

        var result = ProtoFormat.ValidateFrame("proto-browser-result", Encoding.UTF8.GetBytes(json), "chat frame");

        Assert.Equal("failed proto result must contain exactly one of error or notReady", result.Error);
    }

    [Fact]
    public void ValidateFrame_ResultWithAnUnknownMember_FailsWithTheFixedText()
    {
        var json = """{"type":"proto-browser-result","sessionId":"s","protocolVersion":1,"token":"t","requestId":"r","ok":false,"error":"e","extra":1}""";

        var result = ProtoFormat.ValidateFrame("proto-browser-result", Encoding.UTF8.GetBytes(json), "chat frame");

        Assert.Equal("unknown proto result field", result.Error);
    }

    [Fact]
    public void ValidateFrame_SuccessfulResult_ReturnsTheRequestIdAndOk()
    {
        var json = """{"type":"proto-browser-result","sessionId":"s","protocolVersion":1,"token":"t","requestId":"req-9","ok":true,"data":{"kind":"verdict","verdict":""" + Verdict() + "}}";

        var result = ProtoFormat.ValidateFrame("proto-browser-result", Encoding.UTF8.GetBytes(json), "chat frame");

        Assert.True(result.IsOk, result.Error);
        Assert.Equal("req-9", result.Value.RequestId);
        Assert.True(result.Value.Ok);
    }

    [Fact]
    public void ValidateFrame_RequestWithTimeoutMsOutOfRange_UsesThePathPrefix()
    {
        var json = """{"type":"proto-browser-request","sessionId":"s","protocolVersion":1,"requestId":"r","phase":"scrape","slug":"s","markedUrl":"https://e.com/a#x","timeoutMs":900001}""";

        var result = ProtoFormat.ValidateFrame("proto-browser-request", Encoding.UTF8.GetBytes(json), "relay frame");

        Assert.Equal("relay frame.timeoutMs must be between 1 and 900000", result.Error);
    }

    [Fact]
    public void ValidateBrowserData_StyleGuideKind_IsAccepted()
    {
        var data = Encoding.UTF8.GetBytes("{\"kind\":\"style-guide\",\"styleGuide\":" + StyleGuideText(string.Empty) + "}");

        var result = ProtoFormat.ValidateBrowserData(data);

        Assert.True(result.IsOk, result.Error);
    }

    [Fact]
    public void ValidateBrowserData_VerdictWithAPreviewAtTheLimit_AllocatesLessThanOnePayloadBuffer()
    {
        var bytes = VerdictData(Preview(ProtoFormat.PreviewMaxChars));
        string? error = null;

        var allocated = AllocationProbe.BytesPerOp(() => error = ProtoFormat.ValidateBrowserData(bytes).Error, iterations: 20, warmup: 5);

        Assert.Null(error);
        Assert.True(allocated < ProtoFormat.PreviewMaxChars / 8, $"the validator allocated {allocated} bytes per call for a {bytes.Length} byte payload");
    }

    [Fact]
    public void ValidateBrowserData_Garbage_ReturnsAFailureAndNeverThrows()
    {
        foreach (var text in new[] { string.Empty, "{", "[1,", "\ufeff{}", "{\"kind\":\"verdict\",\"verdict\":", "nul" })
        {
            var exception = Record.Exception(() => Assert.False(ProtoFormat.ValidateBrowserData(Encoding.UTF8.GetBytes(text)).IsOk));

            Assert.Null(exception);
        }
    }

    private static string JsonText(string value) => ProtoInboxFixtures.Quote(value);

    private static string StyleGuideText(string extra) =>
        "{\"meta\":{\"url\":\"u\",\"scrapedAt\":1,\"sameOrigin\":true},\"tokens\":{\"customProps\":{},\"colors\":[\"a\"],\"fontStack\":\"f\",\"typeScale\":[],\"spacing\":[],\"radii\":[],\"shadows\":[]},\"components\":{\"button\":{},\"input\":{},\"link\":{}}"
        + extra
        + "}";

    private static byte[] StyleGuide(string extra) => Encoding.UTF8.GetBytes(StyleGuideText(extra));
}

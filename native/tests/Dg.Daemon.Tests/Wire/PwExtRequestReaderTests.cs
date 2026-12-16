using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

public sealed class PwExtRequestReaderTests
{
    private const int PayloadBytes = 8 * 1024 * 1024;

    public static TheoryData<string, string> RequestRows() =>
        PwExtFixtures.Names("pw-ext", PwExtFixtures.PwExtFiles, row => row.Primary == "pw-ext-format/validatePwExtRequest");

    public static TheoryData<string> HandRequests() =>
        [
            """{"verb":"reload","tabId":1}""",
            """{"verb":"reload","tabId":"x"}""",
            """{"verb":"fill","target":"#a","value":"\uD800"}""",
            """{"verb":"fill","target":"#a","value":"😀"}""",
            """{"verb":"fill","target":"#a","value":"\uDE00\uD83D"}""",
            """{"verb":"fill","target":"   ﻿ ","value":"x"}""",
            """{"verb":"fill","target":"\t\n","value":"x"}""",
            """{"verb":"type","target":"#a","text":"\\\"\/\b\f\n\r\t"}""",
            """{"2":1,"verb":"reload","1":2}""",
            """{"verb":"reload","verb":"nope"}""",
            """{"verb":"nope","verb":"reload"}""",
            """{"verb":"fetch","url":"/a","headers":[["a","b"],["c","\uD800"]]}""",
            """{"verb":"fetch","url":"/a","headers":[["a","b"],["c"]]}""",
            """{"verb":"fetch","url":"/a","headers":[["aé","b"]]}""",
            """{"verb":"call","tool":"t","args":{"b":1,"a":[1,2,{"c":"\uD800"}]}}""",
            """{"verb":"click","trusted":true,"at":[1,2]}""",
            """{"verb":"open","url":"http://bücher.example/"}""",
            """ {"verb":"reload"} """,
            """{"verb":"reload"} x""",
            """[]""",
            """null""",
            """{"verb":1}""",
            """{"verb":["fill"]}""",
            """{"verb":{}}""",
        ];

    [Theory]
    [MemberData(nameof(RequestRows))]
    public void ValidateRequest_FixtureRow_EqualsTheTreeValidator(string file, string name)
    {
        var bytes = PwExtFixtures.InputBytes(PwExtFixtures.Row("pw-ext", file, name));

        Assert.Equal(TreeOutcome(bytes), ReaderOutcome(bytes));
    }

    [Theory]
    [MemberData(nameof(HandRequests))]
    public void ValidateRequest_EscapedOrDuplicateOrNestedInput_EqualsTheTreeValidator(string request)
    {
        var bytes = Encoding.UTF8.GetBytes(request);

        Assert.Equal(TreeOutcome(bytes), ReaderOutcome(bytes));
    }

    [Theory]
    [InlineData(new byte[] { 0xFF })]
    [InlineData(new byte[] { 0xC3 })]
    [InlineData(new byte[] { 0xED, 0xA0, 0x80 })]
    [InlineData(new byte[] { 0xF0, 0x9F, 0x98 })]
    [InlineData(new byte[] { 0xE2, 0x80, 0x8B, 0xFF, 0x41 })]
    public void ValidateRequest_InvalidUtf8InAString_EqualsTheTreeValidator(byte[] text)
    {
        foreach (var verb in new[] { "fill", "type", "pick" })
        {
            byte[] bytes = [.. Encoding.UTF8.GetBytes($$"""{"verb":"{{verb}}","target":"#a","text":"x","value":"""), .. "\""u8, .. text, .. "\"}"u8];

            Assert.Equal(TreeOutcome(bytes), ReaderOutcome(bytes));
        }
    }

    [Theory]
    [InlineData(4095)]
    [InlineData(4096)]
    [InlineData(4097)]
    public void ValidateRequest_DeepNesting_EqualsTheTreeValidator(int depth)
    {
        var inner = depth - 1;
        var bytes = Encoding.UTF8.GetBytes($$"""{"verb":"reload","x":{{new string('[', inner)}}{{new string(']', inner)}}}""");

        Assert.Equal(TreeOutcome(bytes), ReaderOutcome(bytes));
    }

    [Fact]
    public void ValidateRequest_LargeValue_DoesNotAllocateThePayload()
    {
        var request = LargeFill();
        PwExtFormat.ValidateRequest(request);

        var before = GC.GetAllocatedBytesForCurrentThread();
        var result = PwExtFormat.ValidateRequest(request);
        var allocated = GC.GetAllocatedBytesForCurrentThread() - before;

        Assert.Equal("pw-ext request.value exceeds 4096 bytes", result.Error);
        Assert.True(allocated < 64 * 1024, $"the validator allocated {allocated} bytes");
    }

    [Fact]
    public void ValidateCliRequest_LargeValue_DoesNotAllocateThePayloadAndGivesItsRange()
    {
        byte[] frame = [.. """{"type":"cli-pw-ext-request","requestId":"r1","request":"""u8, .. LargeFill(), .. "}"u8];
        PwExtFormat.ValidateCliRequest(frame);

        var before = GC.GetAllocatedBytesForCurrentThread();
        var result = PwExtFormat.ValidateCliRequest(frame);
        var allocated = GC.GetAllocatedBytesForCurrentThread() - before;

        Assert.Equal("pw-ext request.value exceeds 4096 bytes", result.Error);
        Assert.True(allocated < 64 * 1024, $"the validator allocated {allocated} bytes");
    }

    [Fact]
    public void ValidateCliRequest_DuplicateRequestMember_GivesTheRangeOfTheLastValue()
    {
        var frame = """ {"type":"cli-pw-ext-request","request":{"verb":"nope"},"requestId":"r1","request":{"verb":"reload"}} """u8.ToArray();

        var result = PwExtFormat.ValidateCliRequest(frame);

        Assert.True(result.IsOk, result.Error);
        Assert.Equal("""{"verb":"reload"}""", Encoding.UTF8.GetString(frame.AsSpan()[result.Value]));
    }

    [Fact]
    public void Step_LargeValue_DoesNotAllocateThePayload()
    {
        var request = LargeFill();
        PwExtStep.Step(request);

        var before = GC.GetAllocatedBytesForCurrentThread();
        var result = PwExtStep.Step(request);
        var allocated = GC.GetAllocatedBytesForCurrentThread() - before;

        Assert.Equal("Filling a field", result.Value);
        Assert.True(allocated < 64 * 1024, $"the step allocated {allocated} bytes");
    }

    private static byte[] LargeFill()
    {
        var bytes = new byte[PayloadBytes];
        bytes.AsSpan().Fill((byte)'a');
        return [.. """{"verb":"fill","target":"#a","value":"""u8, .. "\""u8, .. bytes, .. "\"}"u8];
    }

    private static string ReaderOutcome(byte[] bytes) => PwExtFormat.ValidateRequest(bytes) is { IsOk: true } ? "ok" : PwExtFormat.ValidateRequest(bytes).Error!;

    private static string TreeOutcome(byte[] bytes)
    {
        if (!JsJson.TryParse(bytes, out var value))
            return "pw-ext request is not valid JSON";
        return PwExtFormat.RequestError(new PwExtField(value), PwExtVerbs.Load().Value) ?? "ok";
    }
}

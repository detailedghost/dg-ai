using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

public sealed class PwExtStringifyTests
{
    private const int PayloadBytes = 8 * 1024 * 1024;

    public static TheoryData<string> Values() =>
        [
            """{}""",
            """[]""",
            """ { "a" : [ 1 , 2 ] , "b" : { } } """,
            """{"a":1,"a":"longer value"}""",
            """{"a":"longer value","b":2,"a":1}""",
            """{"a":{"x":1,"x":[1,2,3]},"a":{"y":2,"y":3}}""",
            """{"o":{"k":"first","k":"second value","j":1,"k":0}}""",
            """{"a":1,"a":22}""",
            """{"\/":1,"/":2}""",
            """{"a":"A\/\"\\\b\f\n\r\t\u0001\u001f"}""",
            """{"a":"\uD800","b":"\uDE00\uD83D","c":"😀","d":"😀é€"}""",
            """{"a":"\uD800\uD800x\uDC00"}""",
            """{"n":[1e20,1e21,1e400,-1e400,-0,1.0,0.1,1E-7,123456789012345678901234567890,5e-324,-0.0]}""",
            """{"t":true,"f":false,"z":null}""",
            """[[[{"a":[{"a":1,"a":2}]}]]]""",
            """{"a":1,"b":2,"c":3,"b":{"d":4,"d":5},"c":[],"a":"x"}""",
            """{"":1,"":"2"}""",
            "\"\\u2028\\u2029\\u007f\\u0080\u2028\"",
            """12.50""",
        ];

    [Theory]
    [MemberData(nameof(Values))]
    public void ByteCount_Value_EqualsTheTreeStringifyCount(string json)
    {
        var bytes = Encoding.UTF8.GetBytes(json);

        Assert.Equal(JsJson.ByteCount(JsJson.Parse(bytes)), PwExtStringify.ByteCount(bytes));
    }

    [Fact]
    public void ByteCount_ManyDuplicateAndDistinctKeys_EqualsTheTreeStringifyCount()
    {
        var builder = new StringBuilder("{");
        for (var i = 0; i < 2000; i++)
            builder.Append($$"""{{(i > 0 ? "," : "")}}"k{{i % 300}}":{"v":"{{new string('x', i % 17)}}","v":{{i}}}""");
        var bytes = Encoding.UTF8.GetBytes(builder.Append('}').ToString());

        Assert.Equal(JsJson.ByteCount(JsJson.Parse(bytes)), PwExtStringify.ByteCount(bytes));
    }

    [Theory]
    [InlineData(new byte[] { 0xFF })]
    [InlineData(new byte[] { 0xED, 0xA0, 0x80 })]
    [InlineData(new byte[] { 0xF0, 0x9F, 0x98 })]
    [InlineData(new byte[] { 0xE2, 0x80, 0x8B, 0xFF, 0x41 })]
    public void ByteCount_InvalidUtf8InAKeyOrValue_EqualsTheTreeStringifyCount(byte[] text)
    {
        byte[] inKey = [.. "{\"a"u8, .. text, .. "\":1,\"a"u8, .. text, .. "\":22}"u8];
        byte[] inValue = [.. "{\"a\":\""u8, .. text, .. "\"}"u8];

        Assert.Equal(JsJson.ByteCount(JsJson.Parse(inKey)), PwExtStringify.ByteCount(inKey));
        Assert.Equal(JsJson.ByteCount(JsJson.Parse(inValue)), PwExtStringify.ByteCount(inValue));
    }

    [Fact]
    public void ValidateRequest_LargeCallArgs_DoesNotAllocateThePayload()
    {
        var request = LargeCall();
        PwExtFormat.ValidateRequest(request);

        var before = GC.GetAllocatedBytesForCurrentThread();
        var result = PwExtFormat.ValidateRequest(request);
        var allocated = GC.GetAllocatedBytesForCurrentThread() - before;

        Assert.Equal($"pw-ext request.args exceeds {PwExtFormat.MaxCallArgsBytes} bytes", result.Error);
        Assert.True(allocated < 64 * 1024, $"the validator allocated {allocated} bytes");
    }

    [Fact]
    public void ValidateRequest_LargePhiSitesItem_DoesNotParseTheWholeList()
    {
        byte[] request = [.. """{"verb":"snapshot","phiSites":[1,"""u8, .. Encoding.UTF8.GetBytes($"\"{new string('a', PayloadBytes)}\""), .. "]}"u8];
        PwExtFormat.ValidateRequest(request);

        var before = GC.GetAllocatedBytesForCurrentThread();
        var result = PwExtFormat.ValidateRequest(request);
        var allocated = GC.GetAllocatedBytesForCurrentThread() - before;

        Assert.Equal("pw-ext request.phiSites[0] must be a site key such as \"https://example.org\"", result.Error);
        Assert.True(allocated < 64 * 1024, $"the validator allocated {allocated} bytes");
    }

    private static byte[] LargeCall() =>
        [.. """{"verb":"call","tabId":1,"tool":"t","args":{"a":"""u8, .. Encoding.UTF8.GetBytes($"\"{new string('a', PayloadBytes)}\""), .. "}}"u8];
}

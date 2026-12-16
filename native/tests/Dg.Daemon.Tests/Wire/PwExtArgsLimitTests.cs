using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

public sealed class PwExtArgsLimitTests
{
    private const int ValueChars = 800_000;
    private const int AllocationBoundBytes = 8 * 1024;
    private const int TreeAllocationFloorBytes = 100 * AllocationBoundBytes;
    private static readonly string ArgsError = $"pw-ext request.args exceeds {PwExtFormat.MaxCallArgsBytes} bytes";

    public static TheoryData<string> Verbs() => ["call", "webmcp-call"];

    public static TheoryData<string, string> VerbsAndLimitKinds()
    {
        var data = new TheoryData<string, string>();
        foreach (var verb in new[] { "call", "webmcp-call" })
        foreach (var kind in new[] { "plain", "lone-high-surrogate", "lone-low-surrogate", "duplicate-key-shorter-last" })
            data.Add(verb, kind);
        return data;
    }

    public static TheoryData<string> Corpus() =>
        [
            """{}""",
            """{"a":{"b":[1,2,{"c":[]}],"e":{}},"d":[[],[{}],[[[1]]]]}""",
            "  {\n \"a\" :\t[ 1 ,\r\n 2 ] , \"b\" : { } }  ",
            """{"k":"a much longer first value","k":1}""",
            """{"k":1,"k":"a much longer last value"}""",
            """{"k":{"x":1,"x":2},"j":1,"k":[3]}""",
            """{"b":1,"2":2,"1":3,"a":4,"0":5}""",
            """{"n":[1e20,1e21,1e400,-1e400,-0,-0.0,1.0,1.50,0.1,1E-7]}""",
            """{"a":"A\/\n\"\\\t\u001f"}""",
            """{"A":1,"A":2,"\/":3}""",
            """{"hi":"\ud800","lo":"\udc00x","both":"\udc00\ud800","pair":"😀"}""",
            """{"\ud800":1,"\udc00":2}""",
            """{"a":"é€😀","é":["😀"]}""",
            """{"t":true,"f":false,"z":null}""",
            $$"""{"deep":{{new string('[', 500)}}{{new string(']', 500)}}}""",
            $$"""{"deep":{{string.Concat(Enumerable.Repeat("{\"a\":", 300))}}1{{new string('}', 300)}}}""",
        ];

    [Theory]
    [MemberData(nameof(Corpus))]
    public void ByteCount_ArgsCorpus_EqualsTheTreeStringifyCount(string args)
    {
        var bytes = Encoding.UTF8.GetBytes(args);

        Assert.Equal(TreeCount(args), PwExtStringify.ByteCount(bytes));
    }

    [Theory]
    [MemberData(nameof(Corpus))]
    public void ValidateRequest_ArgsCorpus_GivesTheVerdictOfTheTreeCountOnBothVerbs(string args)
    {
        foreach (var verb in new[] { "call", "webmcp-call" })
        {
            var frame = Frame(verb, args);

            var expected = TreeCount(args) > PwExtFormat.MaxCallArgsBytes ? ArgsError : null;

            Assert.Equal(expected, PwExtFormat.ValidateRequest(frame).Error);
            Assert.Equal(TreeError(frame), PwExtFormat.ValidateRequest(frame).Error);
        }
    }

    [Theory]
    [MemberData(nameof(VerbsAndLimitKinds))]
    public void ValidateRequest_ArgsOfExactlyTheLimit_PassesAndOneOverFailsWithTheExactText(string verb, string kind)
    {
        var atLimit = ArgsOfCount(kind, PwExtFormat.MaxCallArgsBytes);
        var oneOver = ArgsOfCount(kind, PwExtFormat.MaxCallArgsBytes + 1);

        Assert.Equal(PwExtFormat.MaxCallArgsBytes, TreeCount(atLimit));
        Assert.Equal(PwExtFormat.MaxCallArgsBytes, PwExtStringify.ByteCount(Encoding.UTF8.GetBytes(atLimit)));
        Assert.Equal(PwExtFormat.MaxCallArgsBytes + 1, PwExtStringify.ByteCount(Encoding.UTF8.GetBytes(oneOver)));
        Assert.True(PwExtFormat.ValidateRequest(Frame(verb, atLimit)).IsOk);
        Assert.Equal(ArgsError, PwExtFormat.ValidateRequest(Frame(verb, oneOver)).Error);
    }

    [Fact]
    public void ArgsOfCount_DuplicateKeyRow_IsLongerAsTextThanTheLimitAndShorterStringified()
    {
        var args = ArgsOfCount("duplicate-key-shorter-last", PwExtFormat.MaxCallArgsBytes);

        Assert.True(Encoding.UTF8.GetByteCount(args) > PwExtFormat.MaxCallArgsBytes);
        Assert.Equal(PwExtFormat.MaxCallArgsBytes, TreeCount(args));
    }

    [Theory]
    [MemberData(nameof(Verbs))]
    public void ValidateRequest_ArgsHoldingOneHugeString_IsRejectedWithoutAllocatingTheValue(string verb)
    {
        var frame = Frame(verb, $$"""{"a":"{{new string('a', ValueChars)}}"}""");
        string? error = null;

        var allocated = AllocationProbe.BytesPerOp(() => error = PwExtFormat.ValidateRequest(frame).Error, iterations: 200, warmup: 20);

        Assert.Equal(ArgsError, error);
        Assert.True(allocated < AllocationBoundBytes, $"the validator allocated {allocated} bytes per call");
    }

    [Theory]
    [MemberData(nameof(Verbs))]
    public void ValidateRequest_AllocationBound_IsFarBelowWhatTheTreePathAllocatesForTheSameFrame(string verb)
    {
        var frame = Frame(verb, $$"""{"a":"{{new string('a', ValueChars)}}"}""");
        var tables = PwExtVerbs.Load().Value;

        var allocated = AllocationProbe.BytesPerOp(
            () => PwExtFormat.RequestError(new PwExtField(JsJson.Parse(frame)), tables),
            iterations: 5,
            warmup: 2
        );

        Assert.True(allocated > TreeAllocationFloorBytes, $"the tree path allocated only {allocated} bytes per call");
        Assert.False(allocated < AllocationBoundBytes);
    }

    private static string ArgsOfCount(string kind, int count)
    {
        Func<int, string> build = kind switch
        {
            "plain" => pad => $$"""{"k":"{{new string('a', pad)}}"}""",
            "lone-high-surrogate" => pad => $$"""{"k":"\ud800{{new string('a', pad)}}"}""",
            "lone-low-surrogate" => pad => $$"""{"k":"\udc00{{new string('a', pad)}}"}""",
            "duplicate-key-shorter-last" => pad => $$"""{"k":"{{new string('b', 20_000)}}","k":"{{new string('a', pad)}}"}""",
            _ => throw new ArgumentOutOfRangeException(nameof(kind)),
        };
        return build(count - TreeCount(build(0)));
    }

    private static int TreeCount(string args) => JsJson.ByteCount(JsJson.Parse(Encoding.UTF8.GetBytes(args)));

    private static byte[] Frame(string verb, string args) =>
        Encoding.UTF8.GetBytes(
            verb == "call"
                ? $$"""{"verb":"call","tabId":1,"tool":"t","args":{{args}}}"""
                : $$"""{"verb":"webmcp-call","tool":"dg_x_y","args":{{args}}}"""
        );

    private static string? TreeError(byte[] frame) =>
        PwExtFormat.RequestError(new PwExtField(JsJson.Parse(frame)), PwExtVerbs.Load().Value);
}

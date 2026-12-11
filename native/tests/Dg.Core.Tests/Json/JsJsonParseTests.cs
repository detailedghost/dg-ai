using System.Text;
using System.Text.Json;
using Dg.Core.Json;
using Dg.Core.Tests.Daemon;

namespace Dg.Core.Tests.Json;

public sealed class JsJsonParseTests
{
    private const string File = "json/parse/parse.json";

    public static TheoryData<string> RowNames() => DaemonFixtures.RowNames(File);

    private static byte[] InputOf(JsonElement row)
    {
        var input = row.GetProperty("input");
        if (input.TryGetProperty("hex", out var hex))
            return Convert.FromHexString(hex.GetString()!);
        var repeat = input.GetProperty("repeat");
        var open = repeat.GetProperty("open").GetString()!;
        var close = repeat.GetProperty("close").GetString()!;
        var depth = repeat.GetProperty("depth").GetInt32();
        var core = repeat.GetProperty("core").GetString()!;
        var text = new StringBuilder();
        for (var level = 0; level < depth; level++)
            text.Append(open);
        text.Append(core);
        for (var level = 0; level < depth; level++)
            text.Append(close);
        return Encoding.UTF8.GetBytes(text.ToString());
    }

    private static byte[] BytesOf(string text) => Encoding.UTF8.GetBytes(text);

    [Theory]
    [MemberData(nameof(RowNames))]
    public void TryParse_FixtureRow_GivesTheBunVerdict(string name)
    {
        var row = DaemonFixtures.Row(File, name);

        var parsed = JsJson.TryParse(InputOf(row), out var value);

        Assert.Equal(row.GetProperty("ok").GetBoolean(), parsed);
        Assert.Equal(parsed, value is not null);
    }

    public static TheoryData<string> ValidRowNames() =>
        DaemonFixtures.RowNames(File, where: row => row.Flag("ok"));

    [Theory]
    [MemberData(nameof(ValidRowNames))]
    public void Stringify_ParsedFixtureRow_EqualsTheBunResult(string name)
    {
        var row = DaemonFixtures.Row(File, name);
        var input = InputOf(row);
        var expected = row.Flag("textIsInput") ? Encoding.UTF8.GetString(input) : row.GetProperty("text").GetString()!;

        var value = JsJson.Parse(input);

        Assert.Equal(expected, Encoding.UTF8.GetString(JsJson.Stringify(value)));
        Assert.Equal(Encoding.UTF8.GetByteCount(expected), JsJson.ByteCount(value));
    }

    [Fact]
    public void Parse_OverflowingNumber_IsInfinity()
    {
        var value = JsJson.Parse(BytesOf("[1e400,-1e400]"));

        Assert.True(double.IsPositiveInfinity(value.Items[0].AsNumber()));
        Assert.True(double.IsNegativeInfinity(value.Items[1].AsNumber()));
    }

    [Fact]
    public void Parse_NegativeZero_KeepsTheSign()
    {
        var value = JsJson.Parse(BytesOf("-0"));

        Assert.True(double.IsNegative(value.AsNumber()));
        Assert.Equal(0.0, value.AsNumber());
    }

    [Fact]
    public void Parse_LoneSurrogateEscape_KeepsItAsOneUtf16Unit()
    {
        var value = JsJson.Parse(BytesOf("\"\\ud800\""));

        Assert.Equal("\ud800", value.AsString());
        Assert.Equal(1, value.AsString().Length);
    }

    [Fact]
    public void Parse_SurrogatePairEscape_GivesTheNonBmpCharacter()
    {
        var value = JsJson.Parse(BytesOf("\"\\ud83d\\ude00\""));

        Assert.Equal("\U0001F600", value.AsString());
    }

    [Fact]
    public void Parse_InvalidUtf8Byte_DecodesToTheReplacementCharacter()
    {
        var value = JsJson.Parse([0x22, 0xff, 0x22]);

        Assert.Equal("\ufffd", value.AsString());
    }

    [Fact]
    public void Parse_DuplicateKey_KeepsTheFirstPositionWithTheLastValue()
    {
        var value = JsJson.Parse(BytesOf("""{"a":1,"b":2,"a":3}"""));

        Assert.Equal(["a", "b"], value.Properties.Select(property => property.Key));
        Assert.Equal(3, value.Properties[0].Value.AsNumber());
        Assert.Equal(2, value.Properties[1].Value.AsNumber());
    }

    [Fact]
    public void Parse_IntegerLikeKeys_EnumerateAscendingBeforeTheOtherKeys()
    {
        var value = JsJson.Parse(BytesOf("""{"b":1,"2":2,"1":3,"a":4,"10":5,"0":6}"""));

        Assert.Equal(["0", "1", "2", "10", "b", "a"], value.Properties.Select(property => property.Key));
    }

    [Fact]
    public void TryGetProperty_ExistingAndMissingKeys_FindsOnlyTheExistingOne()
    {
        var value = JsJson.Parse(BytesOf("""{"a":1}"""));

        Assert.True(value.TryGetProperty("a", out var found));
        Assert.Equal(1, found!.AsNumber());
        Assert.False(value.TryGetProperty("b", out _));
    }

    [Fact]
    public void Kind_EachNodeType_ReportsItsKind()
    {
        var value = JsJson.Parse(BytesOf("""[null,true,1,"s",[],{}]"""));

        Assert.Equal(
            [JsKind.Null, JsKind.Boolean, JsKind.Number, JsKind.String, JsKind.Array, JsKind.Object],
            value.Items.Select(item => item.Kind)
        );
        Assert.Equal(JsKind.Array, value.Kind);
    }

    [Fact]
    public void ToString_Node_PrintsTheKindOnly()
    {
        var value = JsJson.Parse(BytesOf("""{"secretish":"value-must-not-print"}"""));

        Assert.Equal("Object", value.ToString());
        Assert.Equal("String", value.Properties[0].Value.ToString());
    }

    [Fact]
    public void TryParse_ArrayNestedPast4096Levels_ReturnsFalseWithoutThrowing()
    {
        var text = new string('[', 5000) + new string(']', 5000);

        var parsed = JsJson.TryParse(BytesOf(text), out var value);

        Assert.False(parsed);
        Assert.Null(value);
    }

    [Theory]
    [InlineData("[", "]", 1024 * 1024)]
    [InlineData("{\"a\":", "}", 1024 * 1024)]
    [InlineData("[", "]", 256 * 1024)]
    [InlineData("{\"a\":", "}", 256 * 1024)]
    public void TryParse_FourThousandNinetySixLevels_Succeeds(string open, string close, int stackBytes)
    {
        var (finished, parsed) = ParseOnThread(open, close, 4096, stackBytes);

        Assert.True(finished);
        Assert.True(parsed);
    }

    [Theory]
    [InlineData("[", "]", 1024 * 1024)]
    [InlineData("{\"a\":", "}", 1024 * 1024)]
    [InlineData("[", "]", 256 * 1024)]
    [InlineData("{\"a\":", "}", 256 * 1024)]
    public void TryParse_FourThousandNinetySevenLevels_FailsClosed(string open, string close, int stackBytes)
    {
        var (finished, parsed) = ParseOnThread(open, close, 4097, stackBytes);

        Assert.True(finished);
        Assert.False(parsed);
    }

    [Theory]
    [InlineData("[", "]")]
    [InlineData("{\"a\":", "}")]
    public void Parse_FourThousandNinetySevenLevels_Throws(string open, string close)
    {
        var bytes = BytesOf(string.Concat(Enumerable.Repeat(open, 4097)) + "1" + string.Concat(Enumerable.Repeat(close, 4097)));

        Assert.ThrowsAny<Exception>(() => JsJson.Parse(bytes));
    }

    private static (bool Finished, bool Parsed) ParseOnThread(string open, string close, int depth, int stackBytes)
    {
        var text = string.Concat(Enumerable.Repeat(open, depth)) + "1" + string.Concat(Enumerable.Repeat(close, depth));
        var bytes = BytesOf(text);
        var finished = false;
        var parsed = false;
        var thread = new Thread(
            () =>
            {
                parsed = JsJson.TryParse(bytes, out _);
                finished = true;
            },
            stackBytes
        );

        thread.Start();
        thread.Join();

        return (finished, parsed);
    }

    [Fact]
    public void Parse_InvalidJson_Throws()
    {
        Assert.ThrowsAny<Exception>(() => JsJson.Parse(BytesOf("[1,]")));
    }
}

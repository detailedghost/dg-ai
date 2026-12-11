using System.Buffers;
using System.Text;
using System.Text.Json;
using Dg.Core.Json;
using Dg.Core.Tests.Daemon;

namespace Dg.Core.Tests.Json;

public sealed class JsJsonStringifyTests
{
    private const string File = "json/stringify.json";

    public static TheoryData<string> RowNames() => DaemonFixtures.RowNames(File);

    private static JsValue Parse(string source) => JsJson.Parse(Encoding.UTF8.GetBytes(source));

    private static string Utf8(byte[] bytes) => Encoding.UTF8.GetString(bytes);

    [Theory]
    [MemberData(nameof(RowNames))]
    public void Stringify_FixtureRow_BytesEqualJsonStringify(string name)
    {
        var row = DaemonFixtures.Row(File, name);
        var value = Parse(row.GetProperty("source").GetString()!);

        var bytes = JsJson.Stringify(value);

        Assert.Equal(Encoding.UTF8.GetBytes(row.GetProperty("compact").GetString()!), bytes);
    }

    [Theory]
    [MemberData(nameof(RowNames))]
    public void Stringify_FixtureRowWithIndent2_BytesEqualJsonStringifyWithTwoSpaces(string name)
    {
        var row = DaemonFixtures.Row(File, name);
        var value = Parse(row.GetProperty("source").GetString()!);

        var bytes = JsJson.Stringify(value, 2);

        Assert.Equal(Encoding.UTF8.GetBytes(row.GetProperty("indent2").GetString()!), bytes);
    }

    [Theory]
    [MemberData(nameof(RowNames))]
    public void ByteCount_FixtureRow_EqualsTheByteLengthOfTheWrittenText(string name)
    {
        var row = DaemonFixtures.Row(File, name);
        var value = Parse(row.GetProperty("source").GetString()!);

        Assert.Equal(Encoding.UTF8.GetByteCount(row.GetProperty("compact").GetString()!), JsJson.ByteCount(value));
        Assert.Equal(Encoding.UTF8.GetByteCount(row.GetProperty("indent2").GetString()!), JsJson.ByteCount(value, 2));
    }

    [Fact]
    public void Writer_ObjectBuiltWithBeginAndEnd_KeepsInsertionOrder()
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);

        writer.BeginObject();
        writer.PropertyName("z");
        writer.Number(1);
        writer.PropertyName("a");
        writer.BeginArray();
        writer.String("x");
        writer.Bool(true);
        writer.Bool(false);
        writer.Null();
        writer.EndArray();
        writer.EndObject();

        Assert.Equal("""{"z":1,"a":["x",true,false,null]}""", Utf8(buffer.WrittenSpan.ToArray()));
    }

    [Fact]
    public void Writer_ObjectWithIndent2_UsesTwoSpacesAndOneLineForEmptyContainers()
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer, 2);

        writer.BeginObject();
        writer.PropertyName("list");
        writer.BeginArray();
        writer.EndArray();
        writer.PropertyName("map");
        writer.BeginObject();
        writer.EndObject();
        writer.PropertyName("n");
        writer.Number(1);
        writer.EndObject();

        Assert.Equal("{\n  \"list\": [],\n  \"map\": {},\n  \"n\": 1\n}", Utf8(buffer.WrittenSpan.ToArray()));
    }

    [Fact]
    public void Writer_ValueOfAParsedTree_WritesTheSameBytesAsStringify()
    {
        var value = Parse("""{"a":[1,{"b":null}],"c":"d"}""");
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);

        writer.BeginArray();
        writer.Value(value);
        writer.Value(value);
        writer.EndArray();

        var text = Utf8(JsJson.Stringify(value));
        Assert.Equal($"[{text},{text}]", Utf8(buffer.WrittenSpan.ToArray()));
    }

    [Theory]
    [InlineData(double.NaN, "null")]
    [InlineData(double.PositiveInfinity, "null")]
    [InlineData(double.NegativeInfinity, "null")]
    [InlineData(-0.0, "0")]
    [InlineData(1e21, "1e+21")]
    [InlineData(1e-7, "1e-7")]
    [InlineData(123456789012345680000.0, "123456789012345680000")]
    [InlineData(9007199254740993.0, "9007199254740992")]
    [InlineData(0.000001, "0.000001")]
    [InlineData(-1.5, "-1.5")]
    [InlineData(5e-324, "5e-324")]
    [InlineData(1.7976931348623157e308, "1.7976931348623157e+308")]
    public void Writer_Number_FollowsEcmaScriptNumberToString(double number, string expected)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);

        writer.Number(number);

        Assert.Equal(expected, Utf8(buffer.WrittenSpan.ToArray()));
    }

    [Theory]
    [InlineData("\ud83d\ude00", "\"\ud83d\ude00\"")]
    [InlineData("\u0001\u001f", "\"\\u0001\\u001f\"")]
    [InlineData("\b\t\n\f\r", "\"\\b\\t\\n\\f\\r\"")]
    [InlineData("\"\\", "\"\\\"\\\\\"")]
    [InlineData("/\u007f\u2028\u2029", "\"/\u007f\u2028\u2029\"")]
    public void Writer_String_EscapesAsJsonStringify(string text, string expected)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);

        writer.String(text);

        Assert.Equal(expected, Utf8(buffer.WrittenSpan.ToArray()));
    }

    [Fact]
    public void Writer_StringWithALoneSurrogate_EscapesItAsALowercaseUnit()
    {
        var high = ((char)0xD800).ToString();
        var low = ((char)0xDC00).ToString();
        var cases = new (string Text, string Expected)[]
        {
            (high, "\"\\ud800\""),
            (low, "\"\\udc00\""),
            ("a" + high + "b", "\"a\\ud800b\""),
        };
        foreach (var (text, expected) in cases)
        {
            var buffer = new ArrayBufferWriter<byte>();
            var writer = new JsJsonWriter(buffer);

            writer.String(text);

            Assert.Equal(expected, Utf8(buffer.WrittenSpan.ToArray()));
        }
    }

    [Fact]
    public void Writer_PropertyNameWithLoneSurrogate_EscapesLikeAStringValue()
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);

        writer.BeginObject();
        writer.PropertyName("\ud800");
        writer.Null();
        writer.EndObject();

        Assert.Equal("{\"\\ud800\":null}", Utf8(buffer.WrittenSpan.ToArray()));
    }

    [Theory]
    [InlineData("[]", "[]")]
    [InlineData("{}", "{}")]
    [InlineData("[[],{}]", "[\n  [],\n  {}\n]")]
    [InlineData("{\"a\":[],\"b\":{\"c\":{}}}", "{\n  \"a\": [],\n  \"b\": {\n    \"c\": {}\n  }\n}")]
    [InlineData("[1,[2,[]]]", "[\n  1,\n  [\n    2,\n    []\n  ]\n]")]
    public void Stringify_EmptyAndNestedContainersWithIndent2_MatchJsonStringify(string source, string expected)
    {
        var value = Parse(source);

        Assert.Equal(expected, Utf8(JsJson.Stringify(value, 2)));
        Assert.Equal(expected.Length, JsJson.ByteCount(value, 2));
    }

    [Fact]
    public void ByteCount_TextWithMultiByteAndLoneSurrogate_EqualsTheLengthOfTheWrittenBytes()
    {
        var value = Parse("[\"a\\u00e9\\u20ac\\ud83d\\ude00\\ud800\\u2028\\u0001\"]");
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);

        writer.Value(value);

        Assert.Equal(buffer.WrittenCount, JsJson.ByteCount(value));
        Assert.Equal(JsJson.Stringify(value).Length, JsJson.ByteCount(value));
    }

    [Fact]
    public void ByteCount_EmptyArrayAndNull_AreTheirLiteralLengths()
    {
        Assert.Equal(2, JsJson.ByteCount(Parse("[]")));
        Assert.Equal(4, JsJson.ByteCount(Parse("null")));
        Assert.Equal(2, JsJson.ByteCount(Parse("{}"), 2));
    }
}

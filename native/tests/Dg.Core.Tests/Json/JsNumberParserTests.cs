using Dg.Core.Json;

namespace Dg.Core.Tests.Json;

public sealed class JsNumberParserTests
{
    [Theory]
    [InlineData("0x1F", 31)]
    [InlineData("0XfF", 255)]
    [InlineData("0b101", 5)]
    [InlineData("0B11", 3)]
    [InlineData("0o17", 15)]
    [InlineData("0O7", 7)]
    public void Parse_PrefixedIntegerLiteral_ReadsItInItsRadix(string text, double expected) =>
        Assert.Equal(expected, JsNumberParser.Parse(text));

    [Theory]
    [InlineData("  42  ", 42)]
    [InlineData("\n\t 7 \u2028", 7)]
    [InlineData("\u00a07\ufeff", 7)]
    [InlineData("\u30003\u2029", 3)]
    public void Parse_SurroundingWhiteSpaceAndLineTerminators_AreTrimmed(string text, double expected) =>
        Assert.Equal(expected, JsNumberParser.Parse(text));

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("\n\t")]
    public void Parse_EmptyOrBlankText_IsZero(string text) => Assert.Equal(0, JsNumberParser.Parse(text));

    [Theory]
    [InlineData("-0x10")]
    [InlineData("+0x10")]
    [InlineData("0x")]
    [InlineData("0b")]
    [InlineData("0x1G")]
    [InlineData("0b12")]
    [InlineData("0o8")]
    [InlineData("0x1.8")]
    [InlineData("0x 1")]
    public void Parse_SignBeforePrefixOrBadDigits_IsNaN(string text) => Assert.True(double.IsNaN(JsNumberParser.Parse(text)));

    [Theory]
    [InlineData("Infinity", double.PositiveInfinity)]
    [InlineData("+Infinity", double.PositiveInfinity)]
    [InlineData("-Infinity", double.NegativeInfinity)]
    [InlineData("  Infinity ", double.PositiveInfinity)]
    public void Parse_InfinityLiteral_IsInfinite(string text, double expected) =>
        Assert.Equal(expected, JsNumberParser.Parse(text));

    [Theory]
    [InlineData("1e3", 1000)]
    [InlineData("1E-2", 0.01)]
    [InlineData("1e+3", 1000)]
    [InlineData("-1.5", -1.5)]
    [InlineData("+.5", 0.5)]
    [InlineData("5.", 5)]
    [InlineData("0.0000001", 1e-7)]
    public void Parse_DecimalAndExponentForms_ReadTheirValue(string text, double expected) =>
        Assert.Equal(expected, JsNumberParser.Parse(text));

    [Fact]
    public void Parse_NegativeZero_KeepsTheSign() => Assert.True(double.IsNegative(JsNumberParser.Parse("-0")));

    [Theory]
    [InlineData("abc")]
    [InlineData("12abc")]
    [InlineData("infinity")]
    [InlineData("1e")]
    [InlineData("1_0")]
    [InlineData("1 2")]
    [InlineData("--1")]
    public void Parse_Garbage_IsNaN(string text) => Assert.True(double.IsNaN(JsNumberParser.Parse(text)));

    [Fact]
    public void Parse_NullText_Throws() => Assert.Throws<ArgumentNullException>(() => JsNumberParser.Parse(null!));
}

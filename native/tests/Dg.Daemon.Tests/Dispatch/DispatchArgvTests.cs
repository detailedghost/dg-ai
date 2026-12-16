using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Dispatch;

namespace Dg.Daemon.Tests.Dispatch;

public sealed class DispatchArgvTests
{
    private static JsValue Json(string text) => JsJson.Parse(Encoding.UTF8.GetBytes(text));

    private static JsValue Entry(string argv, string names = "\"msg\"") =>
        Json($$"""{"argv":{{argv}},"params":[{{string.Join(',', names.Split(',').Select(n => $$"""{"name":{{n}}}"""))}}]}""");

    [Fact]
    public void Substitute_ArgvWithNoPlaceholder_IsCopiedWithNoSeparator()
    {
        var result = DispatchArgv.Substitute(Entry("""["echo","hello"]"""), null);

        Assert.True(result.IsOk);
        Assert.Equal(["echo", "hello"], result.Value);
    }

    [Fact]
    public void Substitute_PlaceholderOfAnUndeclaredParam_StaysLiteral()
    {
        var result = DispatchArgv.Substitute(Entry("""["echo","{other}"]"""), Json("""{"other":"x"}"""));

        Assert.Equal(["echo", "{other}"], result.Value);
    }

    [Theory]
    [InlineData("pre{msg}")]
    [InlineData("{msg}post")]
    [InlineData("{ms-g}")]
    [InlineData("{}")]
    public void Substitute_ElementThatIsNotAWholePlaceholder_StaysLiteral(string element)
    {
        var result = DispatchArgv.Substitute(Entry($$"""["echo","{{element}}"]"""), Json("""{"msg":"v"}"""));

        Assert.Equal(["echo", element], result.Value);
    }

    [Fact]
    public void Substitute_TwoDeclaredPlaceholders_InsertsOneSeparatorBeforeTheFirstValue()
    {
        var result = DispatchArgv.Substitute(Entry("""["tool","-x","{a}","{b_2}"]""", "\"a\",\"b_2\""), Json("""{"a":"one","b_2":"two"}"""));

        Assert.Equal(["tool", "-x", "--", "one", "two"], result.Value);
    }

    [Fact]
    public void Substitute_ValueBeginningWithADash_IsRefusedWithTheBunText()
    {
        var result = DispatchArgv.Substitute(Entry("""["echo","{msg}"]"""), Json("""{"msg":"-rf"}"""));

        Assert.False(result.IsOk);
        Assert.Equal("param \"msg\" begins with a dash — refusing to risk option injection", result.Error);
    }

    [Fact]
    public void Substitute_ValueWithADashInsideOrAnEmptyValue_IsAccepted()
    {
        var result = DispatchArgv.Substitute(Entry("""["echo","{msg}","{msg}"]"""), Json("""{"msg":"a-b"}"""));
        var empty = DispatchArgv.Substitute(Entry("""["echo","{msg}"]"""), Json("""{"msg":""}"""));

        Assert.Equal(["echo", "--", "a-b", "a-b"], result.Value);
        Assert.Equal(["echo", "--", ""], empty.Value);
    }

    [Theory]
    [InlineData("""{"msg":7}""")]
    [InlineData("""{"msg":null}""")]
    [InlineData("""{"msg":["x"]}""")]
    [InlineData("""{}""")]
    public void Substitute_ParamThatIsNotAString_IsRefusedWithTheBunText(string parameters)
    {
        var result = DispatchArgv.Substitute(Entry("""["echo","{msg}"]"""), Json(parameters));

        Assert.Equal("param \"msg\" was not supplied as a string", result.Error);
    }

    [Fact]
    public void Substitute_NoParamsObject_IsRefusedWhenAPlaceholderIsDeclared()
    {
        var result = DispatchArgv.Substitute(Entry("""["echo","{msg}"]"""), null);

        Assert.Equal("param \"msg\" was not supplied as a string", result.Error);
    }
}

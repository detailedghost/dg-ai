using Dg.Phone.Listener;

namespace Dg.Phone.Tests.Listener;

public sealed class ListenArgsTests
{
    [Fact]
    public void Parse_NoArguments_HasNoHookAndNoHome()
    {
        var parsed = ListenArgs.Parse([]);

        Assert.NotNull(parsed);
        Assert.Null(parsed.Hook);
        Assert.Null(parsed.DgHome);
    }

    [Fact]
    public void Parse_OnMessageWithWords_TakesEveryWordUpToTheNextOption()
    {
        var parsed = ListenArgs.Parse(["--on-message", "hook", "one", "two", "--on-message-timeout", "5"]);

        Assert.Equal(["hook", "one", "two"], parsed!.Hook!.Argv);
        Assert.Equal(5000, parsed.Hook.TimeoutMs);
    }

    [Fact]
    public void Parse_OnMessageWithoutTimeout_UsesThirtySeconds()
    {
        var parsed = ListenArgs.Parse(["--on-message", "hook"]);

        Assert.Equal(30_000, parsed!.Hook!.TimeoutMs);
    }

    [Theory]
    [InlineData("1.5", 1500)]
    [InlineData("0.0004", 0)]
    [InlineData("120", 120_000)]
    public void Parse_FractionalTimeout_RoundsToMilliseconds(string seconds, long expected)
    {
        var parsed = ListenArgs.Parse(["--on-message", "hook", "--on-message-timeout", seconds]);

        Assert.Equal(expected, parsed!.Hook!.TimeoutMs);
    }

    [Fact]
    public void Parse_LargestTimeoutTheTimerAccepts_IsStillNative()
    {
        var parsed = ListenArgs.Parse(["--on-message", "hook", "--on-message-timeout", "2147483"]);

        Assert.Equal(2_147_483_000, parsed!.Hook!.TimeoutMs);
    }

    [Fact]
    public void Parse_DgHome_IsKept()
    {
        var parsed = ListenArgs.Parse(["--dg-home", "/tmp/home", "--on-message", "hook"]);

        Assert.Equal("/tmp/home", parsed!.DgHome);
        Assert.Equal(["hook"], parsed.Hook!.Argv);
    }

    [Fact]
    public void Parse_TimeoutAloneWithoutAHook_IsStillAccepted()
    {
        Assert.NotNull(ListenArgs.Parse(["--on-message-timeout", "5"]));
    }

    [Theory]
    [InlineData("--on-message")]
    [InlineData("--on-message", "-c")]
    [InlineData("--on-message", "hook", "-x")]
    [InlineData("--on-message=hook")]
    [InlineData("--on-message", "a", "--on-message", "b")]
    [InlineData("--on-message-timeout")]
    [InlineData("--on-message-timeout", "0")]
    [InlineData("--on-message-timeout", "abc")]
    [InlineData("--on-message-timeout", "-5")]
    [InlineData("--on-message-timeout", "5", "--on-message-timeout", "6")]
    [InlineData("--on-message-timeout", "2147484")]
    [InlineData("--on-message-timeout", "4294968")]
    [InlineData("--on-message-timeout", "99999999999999999999")]
    [InlineData("--dg-home")]
    [InlineData("--dg-home", "")]
    [InlineData("--dg-home", "a", "--dg-home", "b")]
    [InlineData("--help")]
    [InlineData("-h")]
    [InlineData("extra")]
    [InlineData("--on-message", "hook", "--unknown")]
    public void Parse_AnythingCommanderWouldTreatDifferently_IsNotNative(params string[] args)
    {
        Assert.Null(ListenArgs.Parse(args));
    }
}

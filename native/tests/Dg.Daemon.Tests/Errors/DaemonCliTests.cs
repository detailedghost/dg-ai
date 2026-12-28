using Dg.Core.Errors;
using Dg.Core.Redact;
using Dg.Daemon.Errors;

namespace Dg.Daemon.Tests.Errors;

[Collection(SharedSecretRegistryCollection.Name)]
public sealed class DaemonCliTests : IDisposable
{
    public DaemonCliTests() => SecretRegistry.Default.Clear();

    public void Dispose() => SecretRegistry.Default.Clear();

    private static (int Code, string Text) Run(Func<int> body)
    {
        using var stderr = new StringWriter();
        var code = DaemonCli.Run(body, stderr);
        return (code, stderr.ToString().ReplaceLineEndings("\n"));
    }

    [Theory]
    [InlineData(nameof(DaemonExitCodes.GeneralFailure), 1)]
    [InlineData(nameof(DaemonExitCodes.NoPortAvailable), 2)]
    [InlineData(nameof(DaemonExitCodes.WslNatNetworking), 3)]
    [InlineData(nameof(DaemonExitCodes.ProtocolMismatch), 4)]
    [InlineData(nameof(DaemonExitCodes.KeychainUnreachable), 69)]
    [InlineData(nameof(DaemonExitCodes.LayoutBlocked), 78)]
    public void ExitCodes_EachName_HasTheValueOfErrorsTs(string name, int expected)
    {
        var value = typeof(DaemonExitCodes).GetField(name)!.GetRawConstantValue();

        Assert.Equal(expected, value);
    }

    [Fact]
    public void ExitCodes_AgentCodes5And6_AreNotPorted()
    {
        var values = typeof(DaemonExitCodes).GetFields().Select(field => field.GetRawConstantValue()).ToArray();

        Assert.DoesNotContain(5, values);
        Assert.DoesNotContain(6, values);
    }

    [Fact]
    public void Exception_GivenMessageAndCode_HoldsBothAndIsNotADgException()
    {
        var failure = new DaemonCliException("boom", 78);

        Assert.Equal("boom", failure.Message);
        Assert.Equal(78, failure.ExitCode);
        Assert.False(typeof(DgException).IsAssignableFrom(typeof(DaemonCliException)));
    }

    [Fact]
    public void Run_BodyReturns_PassesTheCodeThroughAndPrintsNothing()
    {
        var (code, text) = Run(() => 0);

        Assert.Equal(0, code);
        Assert.Equal("", text);
    }

    [Fact]
    public void Run_BodyReturnsNonZero_PassesTheCodeThrough()
    {
        var (code, text) = Run(() => 5);

        Assert.Equal(5, code);
        Assert.Equal("", text);
    }

    [Fact]
    public void Run_CliExceptionWithCode78_Returns78AndPrintsTheDaemonPrefix()
    {
        var (code, text) = Run(() => throw new DaemonCliException("layout is blocked", DaemonExitCodes.LayoutBlocked));

        Assert.Equal(78, code);
        Assert.Equal("dg daemon: layout is blocked\n", text);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    [InlineData(4)]
    public void Run_CliExceptionWithCode_ReturnsThatCode(int exitCode)
    {
        var (code, _) = Run(() => throw new DaemonCliException("failed", exitCode));

        Assert.Equal(exitCode, code);
    }

    [Fact]
    public void Run_CliExceptionMessageWithCredentials_PrintsItRedacted()
    {
        var (code, text) = Run(() => throw new DaemonCliException("rejected Bearer abcdef123456 for a@b.co", 2));

        Assert.Equal(2, code);
        Assert.Equal("dg daemon: rejected Bearer [redacted] for [redacted]\n", text);
    }

    [Fact]
    public void Run_CliExceptionMessageWithANotedSecret_PrintsItRedacted()
    {
        SecretRegistry.Default.Note("noted-owner-token-value");

        var (_, text) = Run(() => throw new DaemonCliException("bad token noted-owner-token-value", 1));

        Assert.Equal("dg daemon: bad token [redacted]\n", text);
    }

    [Fact]
    public void Run_DgException_PrintsTheDaemonPrefixNeverTheDgPrefixAndReturns1()
    {
        var error = new DgError("config.toml", 3, "key", "bad value", "fix it");

        var (code, text) = Run(() => throw error.ToException());

        Assert.Equal(1, code);
        Assert.StartsWith("dg daemon: ", text, StringComparison.Ordinal);
        Assert.DoesNotContain("dg: ", text.Replace("dg daemon: ", "", StringComparison.Ordinal), StringComparison.Ordinal);
        Assert.False(text.StartsWith("dg: ", StringComparison.Ordinal));
    }

    [Fact]
    public void Run_OtherException_PrintsItsMessageWithTheDaemonPrefixAndReturns1()
    {
        var (code, text) = Run(() => throw new InvalidOperationException("unexpected state"));

        Assert.Equal(1, code);
        Assert.Equal("dg daemon: unexpected state\n", text);
    }

    [Fact]
    public void Run_CliExceptionPrinted_WritesToTheGivenStderrOnly()
    {
        var original = Console.Error;
        using var captured = new StringWriter();
        Console.SetError(captured);
        try
        {
            using var stderr = new StringWriter();

            DaemonCli.Run(() => throw new DaemonCliException("only here", 1), stderr);

            Assert.Equal("dg daemon: only here\n", stderr.ToString().ReplaceLineEndings("\n"));
            Assert.Equal("", captured.ToString());
        }
        finally
        {
            Console.SetError(original);
        }
    }
}

using Dg.Parity.Tests.Harness;

namespace Dg.Parity.Tests;

public sealed class PhoneFrontDoorTests
{
    private static readonly string[] Listen = ["agent", "phone", "listen", "--on-message", "hook", "--on-message-timeout", "5"];

    private static string Expected(string[] argv) =>
        $"core argv:{string.Concat(argv.Select(a => $" [{a}]"))}\ncore stdin:\n";

    [Fact]
    public async Task Run_PhoneNativeZero_ExecsCoreWithOriginalArgv()
    {
        var run = await Front(Listen, env: [("DG_PHONE_NATIVE", "0")]);

        Assert.Equal(Expected(Listen), run.Stdout);
        Assert.Equal(0, run.Exit);
    }

    [Fact]
    public async Task Run_ConfigPhoneNativeFalse_ExecsCoreWithOriginalArgv()
    {
        var run = await Front(Listen, config: "[phone]\nnative = false\n");

        Assert.Equal(Expected(Listen), run.Stdout);
    }

    [Fact]
    public async Task Run_PhoneNativeZeroBeatsConfigTrue_ExecsCore()
    {
        var run = await Front(Listen, config: "[phone]\nnative = true\n", env: [("DG_PHONE_NATIVE", "0")]);

        Assert.Equal(Expected(Listen), run.Stdout);
    }

    [Fact]
    public async Task Run_DgFrontZero_ExecsCoreEvenWithPhoneNativeOne()
    {
        var run = await Front(Listen, env: [("DG_FRONT", "0"), ("DG_PHONE_NATIVE", "1")]);

        Assert.Equal(Expected(Listen), run.Stdout);
    }

    [Fact]
    public async Task Run_NoPhoneDatabase_FallsBackToCoreWithOriginalArgv()
    {
        var run = await Front(Listen);

        Assert.Equal(Expected(Listen), run.Stdout);
        Assert.Equal("", run.Stderr);
        Assert.Equal(0, run.Exit);
    }

    [Theory]
    [InlineData("--on-message")]
    [InlineData("--unknown")]
    [InlineData("--on-message-timeout", "nope")]
    public async Task Run_ArgumentsOnlyCommanderUnderstands_FallBackToCore(params string[] extra)
    {
        string[] argv = ["agent", "phone", "listen", .. extra];

        var run = await Front(argv);

        Assert.Equal(Expected(argv), run.Stdout);
    }

    [Fact]
    public async Task Run_OtherPhoneVerbs_StayOnCore()
    {
        string[] argv = ["agent", "phone", "number"];

        var run = await Front(argv);

        Assert.Equal(Expected(argv), run.Stdout);
    }

    private static async Task<RunResult> Front(
        string[] argv,
        string? config = null,
        (string, string)[]? env = null
    )
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake dg-core is a POSIX script");
        var host = FrontDoorHost.Shared;
        using var sandbox = new Sandbox();
        var entry = new ParityCase(
            "phone-front",
            argv,
            Config: config,
            Env: new[] { ("DG_BUILD_VERSION", "9.9.9-front") }
                .Concat(env ?? [])
                .ToDictionary(static e => e.Item1, static e => e.Item2)
        );
        sandbox.Materialize(entry);
        return await Proc.RunAsync(
            host.WithCore,
            argv,
            sandbox.Env(entry, host, "echo"),
            sandbox.WorkingDirectory(entry),
            "",
            true,
            TimeSpan.FromSeconds(30)
        );
    }
}

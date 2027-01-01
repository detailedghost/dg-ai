using Dg.Parity.Tests.Harness;
using Dg.Tests.Shared;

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
    [InlineData("--on-message-timeout", "nope")]
    [InlineData("--on-message", "hook", "--on-message", "again")]
    public async Task Run_ArgumentsOnlyCommanderUnderstands_FallBackToCore(params string[] extra)
    {
        string[] argv = ["agent", "phone", "listen", .. extra];

        var run = await Front(argv);

        Assert.Equal(Expected(argv), run.Stdout);
    }

    public static TheoryData<string[]> FixtureArgv()
    {
        var data = new TheoryData<string[]>();
        string[][] cases =
        [
            ["phone", "--help"],
            ["phone", "text", "--help"],
            ["phone", "nosuch"],
            ["phone", "text"],
            ["agent", "phone", "--help"],
            ["agent", "phone", "text", "--help"],
            ["agent", "phone", "nosuch"],
            ["agent", "phone", "text"],
            ["phone", "listen", "--on-message"],
            ["agent", "phone", "listen", "--bogus"],
        ];
        foreach (var argv in cases)
            data.Add(argv);
        return data;
    }

    [Theory]
    [MemberData(nameof(FixtureArgv))]
    public async Task Run_HelpAndUsageCases_GiveTheBunStdoutStderrAndExitCode(string[] argv)
    {
        var bun = argv[0] == "agent" ? argv[1..] : argv;
        var golden = HelpFixtures.All("phone").Single(item => item.Argv.SequenceEqual(bun) && item.StdoutColumns is null && item.StderrColumns is null);

        var run = await Front(argv);

        Assert.Equal(golden.Stdout, run.Stdout);
        Assert.Equal(golden.Stderr, run.Stderr);
        Assert.Equal(golden.Exit, run.Exit);
    }

    [Theory]
    [InlineData("phone", "text", "+x", "hi", "--vault", "item")]
    [InlineData("phone", "status")]
    [InlineData("agent", "phone", "number")]
    public async Task Run_VerbWithNoNativeHandler_GivesTheDgCoreRun(params string[] argv)
    {
        var run = await Front(argv);

        Assert.Equal(Expected(argv), run.Stdout);
        Assert.Equal("", run.Stderr);
        Assert.Equal(0, run.Exit);
    }

    [Theory]
    [InlineData("phone", "--help")]
    [InlineData("phone", "text", "--help")]
    [InlineData("phone", "nosuch")]
    [InlineData("agent", "phone", "--help")]
    [InlineData("agent", "phone", "text")]
    public async Task Run_PhoneNativeZero_SendsEachPhoneWordToDgCore(params string[] argv)
    {
        var run = await Front(argv, env: [("DG_PHONE_NATIVE", "0")]);

        Assert.Equal(Expected(argv), run.Stdout);
        Assert.Equal(0, run.Exit);
    }

    [Theory]
    [InlineData("phone", "--help")]
    [InlineData("agent", "phone", "text", "--help")]
    public async Task Run_ConfigNativeFalse_SendsEachPhoneWordToDgCore(params string[] argv)
    {
        var run = await Front(argv, config: "[phone]\nnative = false\n");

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

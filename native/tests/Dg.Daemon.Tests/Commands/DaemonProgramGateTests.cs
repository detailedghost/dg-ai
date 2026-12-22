using Dg.Core.Abstractions;
using Dg.Core.Paths;
using Dg.Core.Cli;
using Dg.Daemon.Commands.Cli;
using Dg.Daemon.Gate;

namespace Dg.Daemon.Tests.Commands;

public sealed class DaemonProgramGateTests
{
    private static readonly string[] SkipSet = ["serve", "status", "completion", "autostart status"];

    private static readonly string[] LegacyExempt = ["serve", "completion"];

    public static TheoryData<string> Verbs()
    {
        var data = new TheoryData<string>();
        foreach (var path in ProgramRig.ValidArgv.Keys)
            data.Add(path);
        return data;
    }

    public static TheoryData<string> GatedVerbs()
    {
        var data = new TheoryData<string>();
        foreach (var path in ProgramRig.ValidArgv.Keys.Where(path => !SkipSet.Contains(path)))
            data.Add(path);
        return data;
    }

    private static string[] Argv(string path) => [.. path.Split(' '), .. ProgramRig.ValidArgv[path]];

    [Fact]
    public void ValidArgvTable_CoversEveryVerbOfTheTree()
    {
        using var rig = new ProgramRig();

        Assert.Equal(ProgramRig.LeafPaths(DaemonCommandTree.Load()).Order(StringComparer.Ordinal), ProgramRig.ValidArgv.Keys.Order(StringComparer.Ordinal));
    }

    [Theory]
    [MemberData(nameof(GatedVerbs))]
    public async Task Run_NoStamp_GivesNotNativeAndRunsNoHandler(string path)
    {
        using var rig = new ProgramRig();

        var exit = await rig.RunAsync(Argv(path));

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Empty(rig.Handlers[path].Calls);
        Assert.Equal("", rig.Stdout + rig.Stderr);
    }

    [Theory]
    [InlineData("other-version", 16)]
    [InlineData("current", 15)]
    [InlineData("current", 17)]
    public async Task Run_StaleStamp_GivesNotNativeForAGatedVerb(string version, int schema)
    {
        using var rig = new ProgramRig();
        TestStamp.Write(rig.Paths, version == "current" ? DaemonBuild.PackageVersion : version, schema);

        var exit = await rig.RunAsync(["job", "status"]);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Empty(rig.Handlers["job status"].Calls);
    }

    [Theory]
    [MemberData(nameof(Verbs))]
    public async Task Run_CurrentStamp_RunsTheHandlerAndReturnsItsExitCode(string path)
    {
        using var rig = new ProgramRig();
        rig.StampCurrent();

        var exit = await rig.RunAsync(Argv(path));

        Assert.Equal(ProgramRig.HandlerExit, exit);
        Assert.Single(rig.Handlers[path].Calls);
        Assert.Equal(path.Split(' '), rig.Handlers[path].Calls[0].Path);
    }

    [Theory]
    [InlineData("status")]
    [InlineData("completion")]
    [InlineData("autostart status")]
    [InlineData("serve")]
    public async Task Run_NoStampAndNoLegacyPath_RunsTheVerbsOfTheSkipSet(string path)
    {
        using var rig = new ProgramRig();

        var exit = await rig.RunAsync(Argv(path));

        Assert.Equal(ProgramRig.HandlerExit, exit);
        Assert.Single(rig.Handlers[path].Calls);
    }

    [Fact]
    public async Task Run_JobStatusWithNoStamp_IsNotInTheSkipSet()
    {
        using var rig = new ProgramRig();

        Assert.Equal(ExitCodes.NotNative, await rig.RunAsync(["job", "status"]));
        Assert.Equal(ExitCodes.NotNative, await rig.RunAsync(["autostart", "install"]));
    }

    [Theory]
    [MemberData(nameof(Verbs))]
    public async Task Run_CurrentStampAndALegacyPath_GivesNotNativeExceptForCompletionAndServe(string path)
    {
        using var rig = new ProgramRig();
        rig.StampCurrent();
        rig.LegacyPresent();

        var exit = await rig.RunAsync(Argv(path));

        if (LegacyExempt.Contains(path))
        {
            Assert.Equal(ProgramRig.HandlerExit, exit);
            Assert.Single(rig.Handlers[path].Calls);
        }
        else
        {
            Assert.Equal(ExitCodes.NotNative, exit);
            Assert.Empty(rig.Handlers[path].Calls);
        }
    }

    [Theory]
    [InlineData("status")]
    [InlineData("autostart status")]
    public async Task Run_SkipSetVerbWithALegacyPath_GivesNotNativeBecauseBunChecksTheLayout(string path)
    {
        using var rig = new ProgramRig();
        rig.LegacyPresent();

        Assert.Equal(ExitCodes.NotNative, await rig.RunAsync(Argv(path)));
        Assert.Empty(rig.Handlers[path].Calls);
    }

    [Fact]
    public async Task Run_ValidVerbWithNoHandlerYet_GivesNotNativeEvenWithACurrentStamp()
    {
        using var rig = new ProgramRig();
        rig.StampCurrent();
        rig.Handlers.Remove("stop");

        var exit = await rig.RunAsync(["stop"]);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal("", rig.Stdout + rig.Stderr);
    }

    public static TheoryData<string[]> HelpAndUsageArgv() =>
        new()
        {
            new[] { "--help" },
            new[] { "-h" },
            new[] { "job", "--help" },
            new[] { "job", "logs", "--bogus" },
            new[] { "job", "lgs" },
            new[] { "status", "extra" },
            new[] { "help", "bogus" },
            Array.Empty<string>(),
        };

    [Theory]
    [MemberData(nameof(HelpAndUsageArgv))]
    public async Task Run_HelpAndUsageErrors_PrintNativelyWithNoStampAndALegacyPath(string[] argv)
    {
        using var rig = new ProgramRig();
        rig.LegacyPresent();

        var exit = await rig.RunAsync(argv);

        Assert.NotEqual(ExitCodes.NotNative, exit);
        Assert.NotEqual("", rig.Stdout + rig.Stderr);
        Assert.All(rig.Handlers.Values, handler => Assert.Empty(handler.Calls));
    }

    [Fact]
    public async Task Run_HandlerThrowsDaemonCliException_PrintsOneDaemonLineAndReturnsItsCode()
    {
        using var rig = new ProgramRig();
        rig.StampCurrent();
        rig.Handlers["job logs"] = new StubVerb(_ => throw new Dg.Daemon.Errors.DaemonCliException("boom happened", 3));

        var exit = await rig.RunAsync(["job", "logs", "x"]);

        Assert.Equal(3, exit);
        Assert.Equal("dg daemon: boom happened\n", rig.Stderr);
        Assert.Equal("", rig.Stdout);
    }

    [Fact]
    public async Task Run_HandlerThrowsAnyException_ExitsWithGeneralFailureAndTheDaemonPrefix()
    {
        using var rig = new ProgramRig();
        rig.StampCurrent();
        rig.Handlers["status"] = new StubVerb(_ => throw new IOException("disk gone"));

        var exit = await rig.RunAsync(["status"]);

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: disk gone\n", rig.Stderr);
    }

    [Fact]
    public async Task Run_BareServe_RunsTheServeHandlerWithoutLoadingTheTree()
    {
        using var rig = new ProgramRig();

        var exit = await rig.RunAsync(["serve"]);

        Assert.Equal(ProgramRig.HandlerExit, exit);
        Assert.Single(rig.Handlers["serve"].Calls);
        Assert.Equal(0, rig.TreeLoads);
    }

    [Fact]
    public async Task Run_VersionAlone_PrintsTheBuildVersionAndALineFeedWithoutLoadingTheTree()
    {
        using var rig = new ProgramRig();

        var exit = await rig.RunAsync(["--version"]);

        Assert.Equal(0, exit);
        Assert.Equal("9.9.9-fixture\n", rig.Stdout);
        Assert.Equal("", rig.Stderr);
        Assert.Equal(0, rig.TreeLoads);
    }

    [Theory]
    [InlineData("__complete")]
    [InlineData("__prestart")]
    public async Task Run_HiddenWordAlone_GivesNotNativeWithoutLoadingTheTree(string word)
    {
        using var rig = new ProgramRig();

        var exit = await rig.RunAsync([word]);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal(0, rig.TreeLoads);
        Assert.Equal("", rig.Stdout + rig.Stderr);
    }

    [Fact]
    public async Task Run_CompleteWithWords_GivesNotNativeBecauseMainTsChecksTheFirstArgument()
    {
        using var rig = new ProgramRig();

        Assert.Equal(ExitCodes.NotNative, await rig.RunAsync(["__complete", "job", "lo"]));
        Assert.Equal(0, rig.TreeLoads);
    }

    [Fact]
    public async Task Run_ServeWithAnArgument_IsTheCommanderTooManyArgumentsError()
    {
        using var rig = new ProgramRig();
        rig.StampCurrent();

        var exit = await rig.RunAsync(["serve", "x"]);

        Assert.Equal(1, exit);
        Assert.StartsWith("error: too many arguments for 'serve'. Expected 0 arguments but got 1: x.\n\nUsage: dg daemon serve [options]\n", rig.Stderr);
        Assert.Empty(rig.Handlers["serve"].Calls);
    }

    [Fact]
    public async Task Run_ServeHelp_PrintsTheHelpOnStdout()
    {
        using var rig = new ProgramRig();

        var exit = await rig.RunAsync(["serve", "--help"]);

        Assert.Equal(0, exit);
        Assert.StartsWith("Usage: dg daemon serve [options]\n", rig.Stdout);
        Assert.Empty(rig.Handlers["serve"].Calls);
    }

    [Fact]
    public async Task Run_HelpRequest_UsesTheStdoutWidthAndUsageErrorUsesTheStderrWidth()
    {
        using var rig = new ProgramRig();
        var widths = new TerminalWidths(40, 120);
        var root = DaemonCommandTree.Load();

        await rig.RunAsync(["job", "--help"], widths);
        var stdoutHelp = rig.Stdout;
        using var other = new ProgramRig();
        await other.RunAsync(["job", "--bogus"], widths);

        Assert.Equal(HelpFormatter.Format(root.Find(["job"])!, 40), stdoutHelp);
        Assert.Equal("error: unknown option '--bogus'\n\n" + HelpFormatter.Format(root.Find(["job"])!, 120), other.Stderr);
    }

    [Fact]
    public async Task Run_GroupWithNoVerb_UsesTheStderrWidthForItsHelp()
    {
        using var rig = new ProgramRig();
        var root = DaemonCommandTree.Load();

        var exit = await rig.RunAsync(["job"], new TerminalWidths(120, 40));

        Assert.Equal(1, exit);
        Assert.Equal(HelpFormatter.Format(root.Find(["job"])!, 40), rig.Stderr);
        Assert.Equal("", rig.Stdout);
    }

    [Fact]
    public async Task Run_NativeFlagZeroForServeAndVersion_GivesNotNativeAndPrintsNothing()
    {
        using var rig = new ProgramRig(native: false);

        Assert.Equal(ExitCodes.NotNative, await rig.RunAsync(["serve"]));
        Assert.Equal(ExitCodes.NotNative, await rig.RunAsync(["--version"]));
        Assert.Equal("", rig.Stdout + rig.Stderr);
        Assert.Equal(0, rig.TreeLoads);
    }

    [Fact]
    public async Task Run_NoGateVariableAndNoConfig_RunsServeAndVersionNatively()
    {
        using var rig = new ProgramRig();
        rig.Env.Remove("DG_DAEMON_NATIVE");

        Assert.Equal(ProgramRig.HandlerExit, await rig.RunAsync(["serve"]));
        Assert.Equal(0, await rig.RunAsync(["--version"]));
        Assert.Equal("9.9.9-fixture\n", rig.Stdout);
    }

    [Fact]
    public async Task Run_ConfigDaemonNativeFalse_GivesNotNativeForAnArgvThatWouldRun()
    {
        using var rig = new ProgramRig();
        rig.Env.Remove("DG_DAEMON_NATIVE");
        Directory.CreateDirectory(Path.GetDirectoryName(rig.Paths.ConfigTomlPath)!);
        File.WriteAllText(rig.Paths.ConfigTomlPath, "[daemon]\nnative = false\n");

        Assert.Equal(ExitCodes.NotNative, await rig.RunAsync(["serve"]));
        Assert.Equal(ExitCodes.NotNative, await rig.RunAsync(["--help"]));
        Assert.Equal("", rig.Stdout + rig.Stderr);
    }

    [Fact]
    public async Task Run_ConfigThatDoesNotParse_GivesNotNativeSoDgCoreReportsTheConfigError()
    {
        using var rig = new ProgramRig();
        rig.Env.Remove("DG_DAEMON_NATIVE");
        Directory.CreateDirectory(Path.GetDirectoryName(rig.Paths.ConfigTomlPath)!);
        File.WriteAllText(rig.Paths.ConfigTomlPath, "[daemon\nnative = false\n");

        Assert.Equal(ExitCodes.NotNative, await rig.RunAsync(["serve"]));
        Assert.Equal("", rig.Stdout + rig.Stderr);
    }

    [Fact]
    public async Task Run_DaemonNativeOneWithConfigFalse_RunsNatively()
    {
        using var rig = new ProgramRig();
        Directory.CreateDirectory(Path.GetDirectoryName(rig.Paths.ConfigTomlPath)!);
        File.WriteAllText(rig.Paths.ConfigTomlPath, "[daemon]\nnative = false\n");

        Assert.Equal(ProgramRig.HandlerExit, await rig.RunAsync(["serve"]));
    }

    [Theory]
    [InlineData("__complete")]
    [InlineData("__prestart")]
    public async Task Run_HiddenWordOnTheDefaultGate_StillGivesNotNative(string word)
    {
        using var rig = new ProgramRig();
        rig.Env.Remove("DG_DAEMON_NATIVE");

        Assert.Equal(ExitCodes.NotNative, await rig.RunAsync([word]));
    }

    [Theory]
    [InlineData("job", "status")]
    [InlineData("autostart", "status")]
    public async Task Run_FlatWordsOnTheDefaultGate_FollowTheGateAndStayNativeWhenItIsOn(string word, string verb)
    {
        using var rig = new ProgramRig();
        rig.Env.Remove("DG_DAEMON_NATIVE");
        rig.StampCurrent();

        Assert.Equal(ProgramRig.HandlerExit, await rig.RunAsync([word, verb]));
        rig.Env["DG_DAEMON_NATIVE"] = "0";
        Assert.Equal(ExitCodes.NotNative, await rig.RunAsync([word, verb]));
    }

    [Theory]
    [InlineData("--help")]
    [InlineData("job")]
    public async Task Run_HelpText_NeverNamesTheGate(string word)
    {
        using var rig = new ProgramRig();

        await rig.RunAsync(word == "--help" ? [word] : [word, "--help"]);

        Assert.DoesNotContain("DG_DAEMON_NATIVE", rig.Stdout + rig.Stderr, StringComparison.Ordinal);
        Assert.DoesNotContain("daemon.native", rig.Stdout + rig.Stderr, StringComparison.Ordinal);
        Assert.DoesNotContain("breaker", rig.Stdout + rig.Stderr, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Run_HelpAndUsageErrors_NeverLoadTheTreeMoreThanOncePerRun()
    {
        using var rig = new ProgramRig();

        await rig.RunAsync(["job", "lgs"]);

        Assert.Equal(1, rig.TreeLoads);
    }

    [Theory]
    [InlineData("serve", true)]
    [InlineData("status", true)]
    [InlineData("completion", true)]
    [InlineData("autostart status", true)]
    [InlineData("job status", false)]
    [InlineData("autostart install", false)]
    [InlineData("stop", false)]
    public void StampSkipped_KeyedOnTheFullCommandPath(string path, bool skipped)
    {
        Assert.Equal(skipped, VerbGate.StampSkipped(path));
    }

    [Theory]
    [InlineData("serve", true)]
    [InlineData("completion", true)]
    [InlineData("status", false)]
    [InlineData("autostart status", false)]
    [InlineData("job logs", false)]
    public void LegacyExempt_IsOnlyServeAndCompletion(string path, bool exempt)
    {
        Assert.Equal(exempt, VerbGate.LegacyExempt(path));
    }

    [Fact]
    public void IsNative_ServeAndCompletionWithNoStampAndALegacyPath_StayNative()
    {
        using var rig = new ProgramRig();
        rig.LegacyPresent();

        Assert.True(VerbGate.IsNative("serve", rig.Env));
        Assert.True(VerbGate.IsNative("completion", rig.Env));
        Assert.False(VerbGate.IsNative("status", rig.Env));
    }

    [Fact]
    public void IsNative_CurrentStampAndNoLegacyPath_AllowsAGatedVerb()
    {
        using var rig = new ProgramRig();
        Assert.Equal(DgPaths.Resolve(DgPathSeams.Current(rig.Env)).GetOrThrow(), rig.Paths);
        rig.StampCurrent();

        Assert.True(VerbGate.IsNative("job status", rig.Env));
        Assert.True(VerbGate.IsNative("autostart install", rig.Env));
    }
}

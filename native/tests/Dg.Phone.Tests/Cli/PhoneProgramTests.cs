using Dg.Core.Abstractions;
using Dg.Core.Cli;
using Dg.Core.Output;
using Dg.Phone.Cli;
using Dg.Phone.Listener;

namespace Dg.Phone.Tests.Cli;

public sealed class PhoneProgramTests : IDisposable
{
    private readonly PhoneHomeRig _rig = new();
    private readonly MemoryStream _stdout = new();
    private readonly MemoryStream _stderr = new();
    private readonly Recorder _text = new();

    public void Dispose()
    {
        _rig.Dispose();
        _stdout.Dispose();
        _stderr.Dispose();
    }

    private PhoneProgram Program(PhoneHomeRig? rig = null, params (string Key, string Value)[] env)
    {
        var table = new PhoneVerbTable();
        table.Add("text", _text);
        var merged = new Dictionary<string, string?>((rig ?? _rig).Env, StringComparer.Ordinal);
        foreach (var (key, value) in env)
            merged[key] = value;
        return new PhoneProgram(
            PhoneCommands.LoadTree,
            table,
            merged,
            TerminalWidths.Default,
            new OutputWriter(_stdout),
            new OutputWriter(_stderr),
            "9.9.9"
        );
    }

    [Fact]
    public async Task Run_EligibleHomeAndAHandler_RunsTheHandlerWithTheParse()
    {
        var exit = await Program().RunAsync(["phone", "text", "+bob", "hi", "--as", "ext"], TestContext.Current.CancellationToken);

        Assert.Equal(7, exit);
        Assert.Equal(["text"], _text.Paths.Single().Skip(1));
        Assert.Equal(["+bob", "hi"], _text.Arguments.Single());
    }

    [Fact]
    public async Task Run_VerbWithNoHandler_IsNotNativeAndWritesNothing()
    {
        var exit = await Program().RunAsync(["phone", "status"], TestContext.Current.CancellationToken);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal(0, _stdout.Length + _stderr.Length);
    }

    [Fact]
    public async Task Run_VerbWithNoHandler_NeverOpensTheDatabase()
    {
        using var broken = new PhoneHomeRig(database: false);
        Directory.CreateDirectory(broken.Paths.PhoneRoot);
        File.WriteAllText(Path.Combine(broken.Paths.PhoneRoot, "phone.db"), "not a database");

        var exit = await Program(broken).RunAsync(["phone", "status"], TestContext.Current.CancellationToken);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal("not a database", File.ReadAllText(Path.Combine(broken.Paths.PhoneRoot, "phone.db")));
    }

    [Theory]
    [InlineData("--help")]
    [InlineData("text")]
    [InlineData("nosuch")]
    public async Task Run_GateOff_IsNotNativeEvenForHelpAndUsageErrors(string word)
    {
        var exit = await Program(null, ("DG_PHONE_NATIVE", "0")).RunAsync(["phone", word], TestContext.Current.CancellationToken);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal(0, _stdout.Length + _stderr.Length);
    }

    [Fact]
    public async Task Run_ConfigNativeFalse_IsNotNative()
    {
        Directory.CreateDirectory(_rig.Paths.ConfigDir);
        File.WriteAllText(_rig.Paths.ConfigTomlPath, "[phone]\nnative = false\n");

        var exit = await Program().RunAsync(["phone", "text", "+bob", "hi"], TestContext.Current.CancellationToken);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal(0, _text.Calls);
    }

    [Fact]
    public async Task Run_AmbientHomeHasNativeFalseButTheSelectedDgHomeAllowsIt_RunsTheVerb()
    {
        Directory.CreateDirectory(_rig.Paths.ConfigDir);
        File.WriteAllText(_rig.Paths.ConfigTomlPath, "[phone]\nnative = false\n");
        using var selected = new PhoneHomeRig();

        var table = new PhoneVerbTable();
        table.Add("listen", _text);
        var env = new Dictionary<string, string?>(_rig.Env, StringComparer.Ordinal);
        env.Remove("DG_PATH_FENCE");
        var program = new PhoneProgram(
            PhoneCommands.LoadTree,
            table,
            env,
            TerminalWidths.Default,
            new OutputWriter(_stdout),
            new OutputWriter(_stderr),
            "9.9.9"
        );

        await program.RunAsync(["phone", "listen", "--dg-home", selected.Env["DG_HOME"]!], TestContext.Current.CancellationToken);

        Assert.Equal(1, _text.Calls);
    }

    [Fact]
    public async Task Run_SelectedDgHomeHasNativeFalse_IsNotNativeEvenWhenTheAmbientHomeAllowsIt()
    {
        using var selected = new PhoneHomeRig();
        Directory.CreateDirectory(selected.Paths.ConfigDir);
        File.WriteAllText(selected.Paths.ConfigTomlPath, "[phone]\nnative = false\n");

        var table = new PhoneVerbTable();
        table.Add("listen", _text);
        var env = new Dictionary<string, string?>(_rig.Env, StringComparer.Ordinal);
        env.Remove("DG_PATH_FENCE");
        var program = new PhoneProgram(
            PhoneCommands.LoadTree,
            table,
            env,
            TerminalWidths.Default,
            new OutputWriter(_stdout),
            new OutputWriter(_stderr),
            "9.9.9"
        );

        var exit = await program.RunAsync(
            ["phone", "listen", "--dg-home", selected.Env["DG_HOME"]!],
            TestContext.Current.CancellationToken
        );

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal(0, _text.Calls);
    }

    [Theory]
    [InlineData("listen", "--dg-home", "HOME", "--help")]
    [InlineData("listen", "--help", "--dg-home=HOME")]
    [InlineData("listen", "--dg-home", "HOME", "extra")]
    [InlineData("listen", "--dg-home", "HOME", "--nosuch")]
    [InlineData("listen", "--dg-home", "HOME", "--on-message")]
    [InlineData("listen", "--dg-home")]
    [InlineData("text", "--dg-home", "HOME")]
    [InlineData("--dg-home", "HOME", "listen")]
    [InlineData("nosuch", "--dg-home", "HOME")]
    public async Task Run_EnvGateOffWithADgHome_PrintsNoNativeHelpOrUsageError(params string[] words)
    {
        using var selected = new PhoneHomeRig();

        var exit = await Program(null, ("DG_PHONE_NATIVE", "0")).RunAsync(Argv(words, selected), TestContext.Current.CancellationToken);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal(0, _stdout.Length + _stderr.Length);
    }

    [Theory]
    [InlineData("listen", "--dg-home", "HOME", "--help")]
    [InlineData("listen", "--help", "--dg-home=HOME")]
    [InlineData("listen", "--dg-home", "HOME", "extra")]
    [InlineData("listen", "--dg-home", "HOME", "--nosuch")]
    [InlineData("listen", "--dg-home", "HOME", "--on-message")]
    public async Task Run_SelectedDgHomeHasNativeFalse_PrintsNoNativeHelpOrUsageError(params string[] words)
    {
        using var selected = new PhoneHomeRig();
        TurnNativeOff(selected);

        var exit = await Program(Unfenced()).RunAsync(Argv(words, selected), TestContext.Current.CancellationToken);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal(0, _stdout.Length + _stderr.Length);
    }

    [Theory]
    [InlineData(0, "listen", "--dg-home", "HOME", "--help")]
    [InlineData(1, "listen", "--dg-home", "HOME", "--nosuch")]
    public async Task Run_AmbientHomeHasNativeFalseButTheSelectedDgHomeAllowsIt_PrintsNativeHelpAndUsageErrors(int expected, params string[] words)
    {
        TurnNativeOff(_rig);
        using var selected = new PhoneHomeRig();

        var exit = await Program(Unfenced()).RunAsync(Argv(words, selected), TestContext.Current.CancellationToken);

        Assert.Equal(expected, exit);
        Assert.NotEqual(0, _stdout.Length + _stderr.Length);
    }

    [Theory]
    [InlineData("text", "--dg-home", "HOME")]
    [InlineData("--dg-home", "HOME", "listen")]
    public async Task Run_DgHomeWhereTheCommandDoesNotTakeIt_KeepsTheAmbientGate(params string[] words)
    {
        TurnNativeOff(_rig);
        using var selected = new PhoneHomeRig();

        var exit = await Program(Unfenced()).RunAsync(Argv(words, selected), TestContext.Current.CancellationToken);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal(0, _stdout.Length + _stderr.Length);
    }

    private static void TurnNativeOff(PhoneHomeRig rig)
    {
        Directory.CreateDirectory(rig.Paths.ConfigDir);
        File.WriteAllText(rig.Paths.ConfigTomlPath, "[phone]\nnative = false\n");
    }

    private PhoneHomeRig Unfenced()
    {
        _rig.Env.Remove("DG_PATH_FENCE");
        return _rig;
    }

    private static string[] Argv(string[] words, PhoneHomeRig selected) =>
        ["phone", .. words.Select(word => word.Replace("HOME", selected.Root, StringComparison.Ordinal))];

    [Fact]
    public async Task Run_HomeWithALegacyPhoneFolder_IsNotNativeAndNeverRunsTheHandler()
    {
        using var old = new PhoneHomeRig();
        Directory.CreateDirectory(Path.Combine(old.Paths.LegacyHome, "phone"));

        var exit = await Program(old).RunAsync(["phone", "text", "+bob", "hi"], TestContext.Current.CancellationToken);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal(0, _text.Calls);
    }

    [Theory]
    [InlineData("--line", "work")]
    [InlineData("--line=work")]
    public async Task Run_RemovedLineOption_IsNotNative(params string[] option)
    {
        string[] argv = ["phone", .. option, "text", "+bob", "hi"];

        var exit = await Program().RunAsync(argv, TestContext.Current.CancellationToken);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal(0, _text.Calls);
    }

    [Fact]
    public async Task Run_HelpOnAHomeWithNoDatabase_PrintsWithoutTouchingTheHome()
    {
        using var empty = new PhoneHomeRig(database: false);
        var before = empty.Snapshot();

        var exit = await Program(empty).RunAsync(["phone", "--help"], TestContext.Current.CancellationToken);

        Assert.Equal(0, exit);
        Assert.StartsWith("Usage: dg agent phone", System.Text.Encoding.UTF8.GetString(_stdout.ToArray()), StringComparison.Ordinal);
        Assert.Equal(before, empty.Snapshot());
    }

    [Fact]
    public void Create_ReturnsThePhoneAndAgentPhoneWords()
    {
        var commands = PhoneCommands.Create(_rig.Env, new OutputWriter(_stdout), new OutputWriter(_stderr), "9.9.9");

        Assert.Equal(["phone", "agent phone"], commands.Select(static command => command.Name));
    }

    [Fact]
    public void Verbs_AfterTheTextSlice_HoldListenAndTextAndNothingElse()
    {
        var table = PhoneCommands.Verbs();

        Assert.True(table.TryGet("listen", out var listen));
        Assert.IsType<PhoneListenCommand>(listen);
        Assert.True(table.TryGet("text", out var text));
        Assert.IsType<Dg.Phone.Send.Text.TextVerb>(text);
        foreach (var word in new[] { "status", "number", "open", "vault add", "link" })
            Assert.False(table.TryGet(word, out _));
    }

    [Fact]
    public async Task Run_HomeWithANumberKeyKeptInAFile_RunsTheHandler()
    {
        using var home = new PhoneHomeRig(storeKey: false);

        var exit = await Program(home).RunAsync(["phone", "text", "+bob", "hi"], TestContext.Current.CancellationToken);

        Assert.Equal(7, exit);
        Assert.Equal(1, _text.Calls);
    }

    [Fact]
    public async Task Run_ListenOnAHomeWithAFileKeyThatDoesNotDecode_IsNotNativeAndWritesNothing()
    {
        using var home = new PhoneHomeRig(storeKey: false);
        var table = new PhoneVerbTable();
        table.Add("listen", new PhoneListenCommand());
        var program = new PhoneProgram(
            PhoneCommands.LoadTree,
            table,
            home.Env,
            TerminalWidths.Default,
            new OutputWriter(_stdout),
            new OutputWriter(_stderr),
            "9.9.9"
        );

        var exit = await program.RunAsync(["phone", "listen"], TestContext.Current.CancellationToken);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal(0, _stdout.Length + _stderr.Length);
    }

    private sealed class Recorder : IPhoneVerb
    {
        public int Calls { get; private set; }

        public List<IReadOnlyList<string>> Paths { get; } = [];

        public List<IReadOnlyList<string>> Arguments { get; } = [];

        public ValueTask<int> RunAsync(PhoneRun run, CancellationToken ct)
        {
            Calls++;
            Paths.Add(run.Parsed.Path);
            Arguments.Add(run.Parsed.Arguments);
            return ValueTask.FromResult(7);
        }
    }
}

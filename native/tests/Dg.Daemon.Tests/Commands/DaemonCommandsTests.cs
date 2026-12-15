using System.Text;
using Dg.Core.Abstractions;
using Dg.Core.Output;

namespace Dg.Daemon.Tests.Commands;

public sealed class DaemonCommandsTests
{
    private sealed class Surface(bool native) : IDisposable
    {
        private readonly ProgramRig _rig = new(native);
        private readonly MemoryStream _out = new();
        private readonly MemoryStream _err = new();

        public ICommand[] Commands =>
            DaemonCommands.Create(_rig.Env, new OutputWriter(_out), new OutputWriter(_err), FakeCoreRunner.Exiting(0));

        public string Stdout => Encoding.UTF8.GetString(_out.ToArray());

        public string Stderr => Encoding.UTF8.GetString(_err.ToArray());

        public byte[] StdoutBytes => _out.ToArray();

        public ICommand Find(string name) => Commands.Single(command => command.Name == name);

        public void Stamp() => _rig.StampCurrent();

        public void Dispose() => _rig.Dispose();
    }

    private static async Task<int> RunAsync(Surface surface, string name, params string[] args) =>
        await surface.Find(name).RunAsync(args, TestContext.Current.CancellationToken);

    [Fact]
    public void Create_RegistersTheDaemonCommandAndTheFlatWordsJobAndAutostartOnly()
    {
        using var surface = new Surface(native: true);

        Assert.Equal(["autostart", "daemon", "job"], surface.Commands.Select(command => command.Name).Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task Daemon_HelpFlag_PrintsTheRootHelpOnStdout()
    {
        using var surface = new Surface(native: true);

        var exit = await RunAsync(surface, "daemon", "--help");

        Assert.Equal(0, exit);
        Assert.StartsWith("Usage: dg daemon [options] [command]\n", surface.Stdout);
        Assert.Equal("", surface.Stderr);
    }

    [Fact]
    public async Task Daemon_JobLogsHelp_StartsWithTheUsageLineOnStdout()
    {
        using var surface = new Surface(native: true);

        var exit = await RunAsync(surface, "daemon", "job", "logs", "--help");

        Assert.Equal(0, exit);
        Assert.StartsWith("Usage: dg daemon job logs [options] <name>", surface.Stdout);
        Assert.Equal("", surface.Stderr);
    }

    [Fact]
    public async Task Daemon_JobLogsWithAnUnknownOption_WritesTheErrorABlankLineAndTheHelpToStderr()
    {
        using var surface = new Surface(native: true);

        var exit = await RunAsync(surface, "daemon", "job", "logs", "--bogus");

        Assert.Equal(1, exit);
        Assert.Equal("", surface.Stdout);
        Assert.StartsWith("error: unknown option '--bogus'\n\nUsage: dg daemon job logs [options] <name>\n", surface.Stderr);
    }

    [Fact]
    public async Task Daemon_MisspelledJobVerb_WritesTheSuggestionAndExitsOne()
    {
        using var surface = new Surface(native: true);

        var exit = await RunAsync(surface, "daemon", "job", "lgs");

        Assert.Equal(1, exit);
        Assert.StartsWith("error: unknown command 'lgs'\n(Did you mean logs?)\n\n", surface.Stderr);
    }

    [Fact]
    public async Task Daemon_JobLogsWithATypoedOption_SuggestsTheLongOption()
    {
        using var surface = new Surface(native: true);

        await RunAsync(surface, "daemon", "job", "logs", "--line", "3", "x");

        Assert.StartsWith("error: unknown option '--line'\n(Did you mean --lines?)\n", surface.Stderr);
    }

    [Fact]
    public async Task Daemon_JobLogsWithNoName_ReportsTheMissingArgument()
    {
        using var surface = new Surface(native: true);

        var exit = await RunAsync(surface, "daemon", "job", "logs");

        Assert.Equal(1, exit);
        Assert.StartsWith("error: missing required argument 'name'\n", surface.Stderr);
    }

    [Fact]
    public async Task Daemon_WithNoVerb_WritesTheGroupHelpToStderrAndExitsOne()
    {
        using var surface = new Surface(native: true);

        var exit = await RunAsync(surface, "daemon");

        Assert.Equal(1, exit);
        Assert.Equal("", surface.Stdout);
        Assert.StartsWith("Usage: dg daemon [options] [command]\n", surface.Stderr);
    }

    [Fact]
    public async Task Job_HelpFlag_ParsesAsTheDaemonJobPath()
    {
        using var surface = new Surface(native: true);

        var exit = await RunAsync(surface, "job", "--help");

        Assert.Equal(0, exit);
        Assert.StartsWith("Usage: dg daemon job [options] [command]\n", surface.Stdout);
    }

    [Fact]
    public async Task Autostart_HelpFlag_ParsesAsTheDaemonAutostartPath()
    {
        using var surface = new Surface(native: true);

        var exit = await RunAsync(surface, "autostart", "--help");

        Assert.Equal(0, exit);
        Assert.StartsWith("Usage: dg daemon autostart [options] [command]\n", surface.Stdout);
    }

    [Fact]
    public async Task Job_LogsWithNoName_IsTheUsageErrorOfDaemonJobLogs()
    {
        using var surface = new Surface(native: true);

        var exit = await RunAsync(surface, "job", "logs");

        Assert.Equal(1, exit);
        Assert.StartsWith("error: missing required argument 'name'\n\nUsage: dg daemon job logs [options] <name>\n", surface.Stderr);
    }

    [Fact]
    public async Task Daemon_VersionAlone_PrintsTheBuildVersionWithALineFeedAndNoByteOrderMark()
    {
        using var surface = new Surface(native: true);

        var exit = await RunAsync(surface, "daemon", "--version");

        Assert.Equal(0, exit);
        Assert.Equal("9.9.9-fixture\n"u8.ToArray(), surface.StdoutBytes);
    }

    [Fact]
    public async Task Daemon_HelpBytes_HoldLineFeedsOnlyAndNoByteOrderMark()
    {
        using var surface = new Surface(native: true);

        await RunAsync(surface, "daemon", "job", "--help");

        var bytes = surface.StdoutBytes;
        Assert.True(bytes.Length > 0);
        Assert.DoesNotContain((byte)'\r', bytes);
        Assert.False(bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF);
    }

    public static TheoryData<string[]> VerbsWithNoHandlerYet() => new() { new[] { "job", "setup", "x" }, new[] { "job", "setup", "x", "--refresh" } };

    [Theory]
    [MemberData(nameof(VerbsWithNoHandlerYet))]
    public async Task Daemon_ValidVerbWithNoHandlerYet_GivesNotNative(string[] verb)
    {
        using var surface = new Surface(native: true);
        surface.Stamp();

        var exit = await RunAsync(surface, "daemon", verb);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal("", surface.Stdout + surface.Stderr);
    }

    public static TheoryData<string[]> HiddenWords() => new() { new[] { "__complete", "job", "lo" }, new[] { "__prestart" } };

    [Theory]
    [MemberData(nameof(HiddenWords))]
    public async Task Daemon_HiddenWords_GiveNotNative(string[] args)
    {
        using var surface = new Surface(native: true);

        var exit = await RunAsync(surface, "daemon", args);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal("", surface.Stdout + surface.Stderr);
    }

    public static TheoryData<string, string[]> OptInCases() =>
        new()
        {
            { "daemon", new[] { "--help" } },
            { "daemon", new[] { "job", "logs", "--bogus" } },
            { "daemon", new[] { "--version" } },
            { "daemon", Array.Empty<string>() },
            { "job", new[] { "--help" } },
            { "job", new[] { "logs" } },
            { "autostart", new[] { "--help" } },
            { "autostart", Array.Empty<string>() },
        };

    [Theory]
    [MemberData(nameof(OptInCases))]
    public async Task Run_NativeFlagUnset_GivesNotNativeAndPrintsNothing(string name, string[] args)
    {
        using var surface = new Surface(native: false);

        var exit = await RunAsync(surface, name, args);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal("", surface.Stdout + surface.Stderr);
    }
}

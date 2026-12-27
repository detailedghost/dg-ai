using System.Text.Json;
using Dg.Parity.Tests.Harness;

namespace Dg.Parity.Tests;

public sealed class PhoneReadParityTests
{
    private const string A2 = "agent-a2";
    private const string A1 = "agent-a1";

    private sealed record Home(Sandbox Sandbox, ParityCase Entry, FrontDoorHost Host) : IDisposable
    {
        public void Dispose() => Sandbox.Dispose();

        public Task<RunResult> NativeAsync(params string[] argv) =>
            Proc.RunAsync(Host.WithCore, argv, Sandbox.Env(Entry, Host, "echo"), Sandbox.WorkingDirectory(Entry), "");

        public Task<RunResult> NativeWithClosedStdoutAsync(params string[] argv) =>
            Proc.RunWithClosedStdoutAsync(Host.WithCore, argv, Sandbox.Env(Entry, Host, "echo"), Sandbox.WorkingDirectory(Entry));

        public Task<RunResult> BunAsync(params string[] argv) =>
            Proc.RunAsync(Host.Bun, [Host.BunEntry, .. argv], Sandbox.Env(Entry, Host, "bun"), Sandbox.WorkingDirectory(Entry), "");

        public async Task<string> DumpAsync() => (await ToolAsync("--dump")).Stdout;

        public async Task SeedAsync() => Assert.Equal(0, (await ToolAsync("--seed")).Exit);

        private Task<RunResult> ToolAsync(string mode) =>
            Proc.RunAsync(
                Host.Bun,
                [Path.Combine(Host.RepoRoot, "scripts", "phone-read-fixtures.ts"), mode, Sandbox.Home],
                new Dictionary<string, string>
                {
                    ["PATH"] = Sandbox.Env(Entry, Host, "bun")["PATH"],
                    ["HOME"] = Sandbox.Home,
                    ["TMPDIR"] = Path.Combine(Sandbox.Root, "work"),
                },
                Host.RepoRoot,
                null,
                true,
                TimeSpan.FromSeconds(60)
            );

        public bool ReachedCore => File.Exists(Sandbox.CoreLog);
    }

    private static async Task<Home> NewHomeAsync()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake dg-core is a POSIX script");
        var host = FrontDoorHost.Shared;
        var sandbox = new Sandbox();
        var entry = new ParityCase("phone-read-parity", []);
        sandbox.Materialize(entry);
        var home = new Home(sandbox, entry, host);
        await home.SeedAsync();
        return home;
    }

    private static string[] Ids(RunResult run) =>
        [.. run.Stdout.Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(static l => JsonDocument.Parse(l).RootElement.GetProperty("id").GetString()!)];

    private static void AssertNative(Home home, RunResult run)
    {
        Assert.False(home.ReachedCore, "the front door ran dg-core");
        Assert.Equal("", run.Stderr);
        Assert.Equal(0, run.Exit);
    }

    [Theory]
    [InlineData(null)]
    [InlineData(A1)]
    [InlineData(A2)]
    public async Task Messages_NativeOnASeededHome_GivesTheBunStdoutAndLeavesTheRowsAlone(string? ext)
    {
        using var native = await NewHomeAsync();
        using var bun = await NewHomeAsync();
        string[] argv = ext is null ? ["phone", "messages"] : ["phone", "messages", "--as", ext];

        var nativeRun = await native.NativeAsync(argv);
        var bunRun = await bun.BunAsync(argv);

        AssertNative(native, nativeRun);
        Assert.Equal(bunRun.Stdout, nativeRun.Stdout);
        Assert.Equal(await bun.DumpAsync(), await native.DumpAsync());
    }

    [Fact]
    public async Task Unread_NativeAsAnotherAgentOnARoomOutRow_LeavesTheBunViewOfThisAgentAsItWas()
    {
        using var native = await NewHomeAsync();
        using var bun = await NewHomeAsync();

        var nativeRun = await native.NativeAsync("phone", "unread", "--as", A1);
        var afterNative = await native.BunAsync("phone", "unread", "--as", A2);
        var bunOnly = await bun.BunAsync("phone", "unread", "--as", A2);

        AssertNative(native, nativeRun);
        Assert.Equal(["r01", "r04"], Ids(nativeRun));
        Assert.Equal(bunOnly.Stdout, afterNative.Stdout);
        Assert.Equal(["r01"], Ids(afterNative));
        Assert.Equal(await bun.DumpAsync(), await native.DumpAsync());
    }

    [Fact]
    public async Task Unread_NativeAsThisAgent_PrintsTheRoomOutRowOnceAndBunThenFindsNothingMore()
    {
        using var native = await NewHomeAsync();
        using var bun = await NewHomeAsync();

        var first = await native.NativeAsync("phone", "unread", "--as", A2);
        var again = await native.NativeAsync("phone", "unread", "--as", A2);
        var afterNative = await native.BunAsync("phone", "unread", "--as", A2);
        var bunFirst = await bun.BunAsync("phone", "unread", "--as", A2);
        var bunAgain = await bun.BunAsync("phone", "unread", "--as", A2);

        AssertNative(native, first);
        Assert.Equal(["r01", "r02"], Ids(first));
        Assert.Empty(Ids(again));
        Assert.Equal(["r01"], Ids(bunFirst));
        Assert.Equal(bunAgain.Stdout, afterNative.Stdout);
        Assert.Equal(await bun.DumpAsync(), await native.DumpAsync());
    }

    [Fact]
    public async Task Unread_NativeOnTheSharedView_GivesTheBunStdoutAndRows()
    {
        using var native = await NewHomeAsync();
        using var bun = await NewHomeAsync();

        var nativeRun = await native.NativeAsync("phone", "unread");
        var bunRun = await bun.BunAsync("phone", "unread");

        AssertNative(native, nativeRun);
        Assert.Equal(bunRun.Stdout, nativeRun.Stdout);
        Assert.Equal(await bun.DumpAsync(), await native.DumpAsync());
    }

    [Theory]
    [InlineData("unread")]
    [InlineData("watch")]
    public async Task Run_NativeWhoseStdoutReaderLeft_ExitsOneAndMarksNothing(string verb)
    {
        using var native = await NewHomeAsync();
        var before = await native.DumpAsync();

        var run = await native.NativeWithClosedStdoutAsync("phone", verb);

        Assert.False(native.ReachedCore, "the front door ran dg-core");
        Assert.Equal(1, run.Exit);
        Assert.Equal("dg agent: cannot write to stdout; messages not printed stay unread", run.Stderr);
        Assert.Equal(before, await native.DumpAsync());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Watch_NativeWithAForBound_GivesTheBunStdoutAndRows(bool onlyNew)
    {
        using var native = await NewHomeAsync();
        using var bun = await NewHomeAsync();
        string[] argv = onlyNew ? ["phone", "watch", "--for", "1", "--new"] : ["phone", "watch", "--for", "1"];

        var nativeRun = await native.NativeAsync(argv);
        var bunRun = await bun.BunAsync(argv);
        var afterNative = await native.BunAsync("phone", "unread");
        var bunAfter = await bun.BunAsync("phone", "unread");

        AssertNative(native, nativeRun);
        Assert.Equal(bunRun.Stdout, nativeRun.Stdout);
        Assert.Equal(bunAfter.Stdout, afterNative.Stdout);
        Assert.Equal(await bun.DumpAsync(), await native.DumpAsync());
    }

    [Fact]
    public async Task Watch_NativeAsThisAgent_PrintsTheRoomOutRowAndBunWatchStillPrintsItsOwnView()
    {
        using var native = await NewHomeAsync();
        using var bun = await NewHomeAsync();

        var nativeRun = await native.NativeAsync("phone", "watch", "--as", A2, "--for", "1");
        var afterNative = await native.BunAsync("phone", "watch", "--as", A2, "--for", "1");
        var bunFirst = await bun.BunAsync("phone", "watch", "--as", A2, "--for", "1");
        var bunAgain = await bun.BunAsync("phone", "watch", "--as", A2, "--for", "1");

        AssertNative(native, nativeRun);
        Assert.Equal(["r01", "r02"], Ids(nativeRun));
        Assert.Equal(["r01"], Ids(bunFirst));
        Assert.Equal(bunAgain.Stdout, afterNative.Stdout);
        Assert.Equal(await bun.DumpAsync(), await native.DumpAsync());
    }
}

using System.Text;
using Dg.Core.Abstractions;
using Dg.Core.Output;
using Dg.Daemon.Commands;
using Dg.Daemon.Gate;

namespace Dg.Daemon.Tests.Commands;

public sealed class LifecycleGateTests
{
    private static readonly string[] Lifecycle =
    [
        "status",
        "start",
        "stop",
        "restart",
        "autostart install",
        "autostart remove",
        "autostart status",
        "origin show",
        "origin clear",
        "sessions clear",
        "settings",
        "completion",
    ];

    private sealed class Surface : IDisposable
    {
        private readonly LifecycleRig _rig = new();
        private readonly MemoryStream _out = new();
        private readonly MemoryStream _err = new();

        public Surface()
        {
            Core = FakeCoreRunner.Exiting(99);
        }

        public FakeCoreRunner Core { get; }

        public LifecycleRig Rig => _rig;

        public string Stdout => Encoding.UTF8.GetString(_out.ToArray());

        public string Stderr => Encoding.UTF8.GetString(_err.ToArray());

        public void Stamp() => TestStamp.WriteCurrent(_rig.Paths);

        public void LegacyPresent()
        {
            var source = LegacyLayoutProbe.Entries(_rig.Paths)[0].Sources[0];
            Directory.CreateDirectory(Path.GetDirectoryName(source)!);
            File.WriteAllText(source, "legacy");
        }

        public async Task<int> RunAsync(params string[] args) =>
            await DaemonCommands
                .Create(_rig.Env, new OutputWriter(_out), new OutputWriter(_err), Core)
                .Single(command => command.Name == "daemon")
                .RunAsync(args, TestContext.Current.CancellationToken);

        public void Dispose() => _rig.Dispose();
    }

    [Fact]
    public void LifecycleVerbs_RegistersAHandlerForEachLifecycleVerbAndNoJobVerbYet()
    {
        using var rig = new LifecycleRig();

        var keys = LifecycleVerbs.Create(rig.Host).Keys;

        Assert.All(Lifecycle, path => Assert.Contains(path, keys));
        Assert.DoesNotContain(keys, key => key.StartsWith("job", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Start_HomeWithNoStamp_GivesNotNativeAndPrintsNothing()
    {
        using var surface = new Surface();

        var exit = await surface.RunAsync("start");

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal("", surface.Stdout + surface.Stderr);
        Assert.False(File.Exists(surface.Rig.Paths.PidPath));
    }

    [Fact]
    public async Task Status_HomeWithNoStamp_RunsNativelyAndReportsNoLiveDaemon()
    {
        using var surface = new Surface();

        var exit = await surface.RunAsync("status");

        Assert.Equal(0, exit);
        Assert.Equal("dg daemon: no live daemon\n", surface.Stdout);
        Assert.Empty(surface.Core.Calls);
    }

    [Fact]
    public async Task AutostartStatus_HomeWithNoStamp_RunsNativelyAndReportsNotInstalled()
    {
        using var surface = new Surface();

        var exit = await surface.RunAsync("autostart", "status");

        Assert.Equal(0, exit);
        Assert.Equal("autostart: not installed\n", surface.Stdout);
    }

    [Theory]
    [InlineData("stop")]
    [InlineData("origin", "show")]
    [InlineData("origin", "clear")]
    [InlineData("sessions", "clear")]
    [InlineData("settings")]
    [InlineData("autostart", "remove")]
    public async Task Verb_HomeWithNoStamp_GivesNotNative(params string[] argv)
    {
        using var surface = new Surface();

        var exit = await surface.RunAsync(argv);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal("", surface.Stdout + surface.Stderr);
    }

    [Fact]
    public async Task Stop_StampedHomeWithNoDaemon_RunsNatively()
    {
        using var surface = new Surface();
        surface.Stamp();

        var exit = await surface.RunAsync("stop");

        Assert.Equal(0, exit);
        Assert.Equal("dg daemon: no live daemon\n", surface.Stdout);
    }

    [Fact]
    public async Task OriginShow_StampedHome_RunsNatively()
    {
        using var surface = new Surface();
        surface.Stamp();

        var exit = await surface.RunAsync("origin", "show");

        Assert.Equal(0, exit);
        Assert.Equal("no origin pinned yet\n", surface.Stdout);
    }

    [Fact]
    public async Task SessionsClear_StampedHomeWithNoDaemon_ExitsOneNatively()
    {
        using var surface = new Surface();
        surface.Stamp();

        var exit = await surface.RunAsync("sessions", "clear");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: no daemon is running\n", surface.Stderr);
    }

    [Theory]
    [InlineData("status")]
    [InlineData("start")]
    [InlineData("restart")]
    [InlineData("autostart", "install")]
    [InlineData("autostart", "remove")]
    [InlineData("autostart", "status")]
    public async Task Verb_StampedHomeWithABlockedLayout_GivesNotNativeSoDgCorePrintsTheBlockText(params string[] argv)
    {
        using var surface = new Surface();
        surface.Stamp();
        surface.LegacyPresent();

        var exit = await surface.RunAsync(argv);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal("", surface.Stdout + surface.Stderr);
        Assert.False(File.Exists(surface.Rig.Paths.PidPath));
    }

    [Fact]
    public async Task Completion_StampedHomeWithABlockedLayout_StillPrintsNatively()
    {
        using var surface = new Surface();
        surface.Stamp();
        surface.LegacyPresent();

        var exit = await surface.RunAsync("completion", "bash");

        Assert.Equal(0, exit);
        Assert.NotEmpty(surface.Stdout);
        Assert.Empty(surface.Core.Calls);
    }
}

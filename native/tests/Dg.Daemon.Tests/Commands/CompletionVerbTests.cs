using Dg.Core.Abstractions;
using Dg.Core.Output;

namespace Dg.Daemon.Tests.Commands;

public sealed class CompletionVerbTests
{
    public static TheoryData<string> Shells() => new() { "bash", "zsh", "fish" };

    private static string DataFile(string shell) => RepoPaths.Combine("pkg", "common", "data", $"dg-completion.{shell}");

    private sealed class Surface(bool stamped) : IDisposable
    {
        private readonly LifecycleRig _rig = new();
        private readonly MemoryStream _out = new();
        private readonly MemoryStream _err = new();
        private readonly FakeCoreRunner _core = FakeCoreRunner.Exiting(99);

        public IReadOnlyList<string[]> CoreCalls => _core.Calls;

        public byte[] StdoutBytes => _out.ToArray();

        public string Stderr => System.Text.Encoding.UTF8.GetString(_err.ToArray());

        public async Task<int> RunAsync(params string[] args)
        {
            if (stamped)
                TestStamp.WriteCurrent(_rig.Paths);
            var daemon = DaemonCommands.Create(_rig.Env, new OutputWriter(_out), new OutputWriter(_err), _core).Single(command => command.Name == "daemon");
            return await daemon.RunAsync(args, TestContext.Current.CancellationToken);
        }

        public void Dispose() => _rig.Dispose();
    }

    [Theory]
    [MemberData(nameof(Shells))]
    public async Task Completion_Shell_PrintsTheEmbeddedScriptBytesWithExitZeroInAStampedHome(string shell)
    {
        using var surface = new Surface(stamped: true);

        var exit = await surface.RunAsync("completion", shell);

        Assert.Equal(0, exit);
        Assert.Equal(File.ReadAllBytes(DataFile(shell)), surface.StdoutBytes);
        Assert.Equal("", surface.Stderr);
        Assert.Empty(surface.CoreCalls);
    }

    [Theory]
    [MemberData(nameof(Shells))]
    public async Task Completion_Shell_PrintsTheSameBytesInAHomeWithNoStamp(string shell)
    {
        using var surface = new Surface(stamped: false);

        var exit = await surface.RunAsync("completion", shell);

        Assert.Equal(0, exit);
        Assert.Equal(File.ReadAllBytes(DataFile(shell)), surface.StdoutBytes);
        Assert.Empty(surface.CoreCalls);
    }

    [Fact]
    public async Task Completion_UnknownShell_GivesTheCommanderChoicesErrorWithExitOneAndNeverNotNative()
    {
        using var surface = new Surface(stamped: true);

        var exit = await surface.RunAsync("completion", "nope");

        Assert.Equal(1, exit);
        Assert.StartsWith("error: command-argument value 'nope' is invalid for argument 'shell'. Allowed choices are bash, zsh, fish.\n", surface.Stderr, StringComparison.Ordinal);
        Assert.Empty(surface.StdoutBytes);
    }

    [Theory]
    [MemberData(nameof(Shells))]
    public void DataFiles_HoldTheScriptWithLineFeedsOnlyAndNoByteOrderMark(string shell)
    {
        var bytes = File.ReadAllBytes(DataFile(shell));

        Assert.NotEmpty(bytes);
        Assert.DoesNotContain((byte)'\r', bytes);
        Assert.False(bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF);
    }
}

using Dg.Cli;
using Dg.Parity.Tests.Harness;
using Dg.Routing;

namespace Dg.Parity.Tests.Daemon;

public sealed class DaemonServeFrontDoorTests
{
    private static readonly string[] Serve = ["daemon", "serve"];

    private static string Expected(string[] argv) =>
        $"core argv:{string.Concat(argv.Select(a => $" [{a}]"))}\ncore stdin:\n";

    [Fact]
    public void Resolve_DaemonServe_IsTheNativeDaemonCommand()
    {
        var target = CompositionRoot.BuildRoute().Resolve(Serve);

        Assert.Equal("daemon", Assert.IsType<Route.Native>(target).Command.Name);
    }

    [Fact]
    public async Task Run_NativeFlagUnset_ExecsCoreWithOriginalArgv()
    {
        var run = await Front(Serve, []);

        Assert.Equal(Expected(Serve), run.Stdout);
        Assert.Equal(0, run.Exit);
    }

    [Theory]
    [InlineData("0")]
    [InlineData("")]
    public async Task Run_NativeFlagNotOne_ExecsCoreWithOriginalArgv(string flag)
    {
        var run = await Front(Serve, [("DG_DAEMON_NATIVE", flag)]);

        Assert.Equal(Expected(Serve), run.Stdout);
    }

    private static async Task<RunResult> Front(string[] argv, (string, string)[] env)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake dg-core is a POSIX script");
        var host = FrontDoorHost.Shared;
        using var sandbox = new Sandbox();
        var entry = new ParityCase(
            "daemon-serve-front",
            argv,
            Env: new[] { ("DG_BUILD_VERSION", "9.9.9-front") }.Concat(env).ToDictionary(static e => e.Item1, static e => e.Item2)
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

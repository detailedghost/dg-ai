using System.Text.Json;
using Dg.Core.Daemon;
using Dg.Daemon.Autostart;
using Dg.Daemon.Commands;

namespace Dg.Daemon.Tests.Commands;

public sealed class JobLoginUnitTests
{
    private const string Question = "Start dg at login, so this job runs after a restart of the machine? [Y/n] ";
    private const string Hint = "hint: dg does not start at login — run dg autostart install";

    private sealed class Seeded : IDisposable
    {
        public Seeded(LifecycleRig rig)
        {
            Rig = rig;
            Daemon = StubDaemon.Healthy(
                LifecycleRig.Instance,
                request => request.Path == "/jobs"
                    ? new StubReply(200, $$"""{"instanceId":"{{LifecycleRig.Instance}}","jobs":[{"label":"x","state":"running","pid":77,"restarts":0,"logFile":"/log/x.log"},{"label":"y","state":"running","pid":78,"restarts":0,"logFile":"/log/y.log"}]}""")
                    : null
            );
            rig.Control.Alive.Add(4242);
            rig.WritePidFile(LifecycleRig.HandleOn(Daemon.Port));
            rig.WriteProgram();
            Directory.CreateDirectory(rig.Paths.DaemonDir);
            File.WriteAllText(rig.Paths.DaemonConfigPath, """{"jobsVersion":2,"jobs":{"x":{"continuous":true,"argv":["/bin/sleep","1"],"cwd":"/"},"y":{"continuous":true,"argv":["/bin/sleep","1"],"cwd":"/"}}}""");
        }

        public LifecycleRig Rig { get; }

        public StubDaemon Daemon { get; }

        public List<string> Asked { get; } = [];

        public JobHost Host(bool terminal, string? answer) =>
            new()
            {
                Lifecycle = Rig.Host,
                Loopback = new LoopbackHttp(),
                OpenStore = () => throw new InvalidOperationException("no store"),
                StoreAvailable = () => true,
                IsTerminal = () => terminal,
                ReadLine = (question, _) =>
                {
                    Asked.Add(question);
                    return ValueTask.FromResult(answer);
                },
                OnInterrupt = _ => new MemoryStream(),
                Delay = (_, _) => Task.CompletedTask,
                Zone = TimeZoneInfo.Utc,
            };

        public bool LoginUnitAsked() => JsonDocument.Parse(File.ReadAllText(Rig.Paths.DaemonConfigPath)).RootElement.TryGetProperty("loginUnitAsked", out var asked) && asked.GetBoolean();

        public void Dispose() => Daemon.Dispose();
    }

    private static Task EnableAsync(JobHost host, string name) =>
        JobStateVerbs.EnableAsync(host, new Dg.Daemon.Commands.Cli.CliResult.Matched(["job", "enable"], [name], new Dictionary<string, Dg.Daemon.Commands.Cli.OptionValue>(StringComparer.Ordinal), ["job", "enable", name], -1), TestContext.Current.CancellationToken);

    [Fact]
    public async Task Enable_TerminalWithNoUnitAndAnswerN_AsksOneTimeWritesNoUnitAndMarksTheHome()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig);

        await EnableAsync(seeded.Host(terminal: true, "n"), "x");
        await EnableAsync(seeded.Host(terminal: true, "n"), "y");

        Assert.Equal([Question], seeded.Asked);
        Assert.False(File.Exists(rig.SystemdUnitPath));
        Assert.True(seeded.LoginUnitAsked());
    }

    [Theory]
    [InlineData("")]
    [InlineData("Y")]
    [InlineData("yes")]
    public async Task Enable_TerminalAnswerThatMeansYes_InstallsTheUnitAndMarksTheHome(string answer)
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig);

        await EnableAsync(seeded.Host(terminal: true, answer), "x");

        Assert.True(File.Exists(rig.SystemdUnitPath));
        Assert.Contains("autostart installed (systemd): dg daemon starts at login", rig.Stdout, StringComparison.Ordinal);
        Assert.True(seeded.LoginUnitAsked());
    }

    [Fact]
    public async Task Enable_TerminalAnswerAtEndOfInput_InstallsNothingAndMarksTheHome()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig);

        await EnableAsync(seeded.Host(terminal: true, null), "x");

        Assert.False(File.Exists(rig.SystemdUnitPath));
        Assert.True(seeded.LoginUnitAsked());
    }

    [Fact]
    public async Task Enable_InstallThatFails_WarnsContinuesAndLeavesTheHomeUnmarked()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig);
        Directory.CreateDirectory(Path.GetDirectoryName(rig.SystemdUnitPath)!);
        Directory.CreateDirectory(rig.SystemdUnitPath);

        await EnableAsync(seeded.Host(terminal: true, "y"), "x");

        Assert.Contains("warning:", rig.Stderr, StringComparison.Ordinal);
        Assert.Contains("enabled job \"x\"", rig.Stdout, StringComparison.Ordinal);
        Assert.False(seeded.LoginUnitAsked());
    }

    [Fact]
    public async Task Enable_NoTerminal_AsksNothingAndPrintsTheHint()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig);

        await EnableAsync(seeded.Host(terminal: false, "y"), "x");

        Assert.Empty(seeded.Asked);
        Assert.Contains(Hint, rig.Stderr, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Enable_UnitThatRecordsThisHome_AsksNothingAndPrintsNoHint()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig);
        rig.WriteLoginUnit(AutostartKind.Systemd);

        await EnableAsync(seeded.Host(terminal: true, "y"), "x");

        Assert.Empty(seeded.Asked);
        Assert.DoesNotContain(Hint, rig.Stderr, StringComparison.Ordinal);
    }
}

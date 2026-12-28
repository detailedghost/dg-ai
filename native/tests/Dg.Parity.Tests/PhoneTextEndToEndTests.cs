using System.Diagnostics;
using System.Text.Json;
using Dg.Core.Paths;
using Dg.Parity.Tests.Harness;

namespace Dg.Parity.Tests;

public sealed class PhoneTextEndToEndTests
{
    private const string Version = "9.9.9-front";

    [Fact]
    public async Task Run_TextWithALiveNativeListener_SendsThroughItWithNoBunAndPrintsViaRelay()
    {
        await using var home = await Home.OpenAsync();
        using var listener = home.StartListener(Version);
        try
        {
            await home.WaitForSocketAsync(listener);

            var run = await home.TextAsync(Version, "+alice", "hi");

            Assert.Equal(0, run.Exit);
            Assert.False(File.Exists(home.Sandbox.CoreLog), "the front door ran dg-core");
            using var json = JsonDocument.Parse(run.Stdout);
            Assert.Equal("relay", json.RootElement.GetProperty("via").GetString());
            Assert.Equal("+alice", json.RootElement.GetProperty("handle").GetString());
            Assert.Equal("", run.Stderr);
        }
        finally
        {
            Home.Stop(listener);
        }
    }

    [Fact]
    public async Task Run_TextWhoseStdoutReaderLeft_ExitsZeroSoThatNoCallerSendsItAgain()
    {
        await using var home = await Home.OpenAsync();
        using var listener = home.StartListener(Version);
        try
        {
            await home.WaitForSocketAsync(listener);

            var run = await home.TextWithClosedStdoutAsync(Version, "+alice", "hi");

            Assert.Equal("dg agent: the message was sent but its result could not be printed; do not send it again", run.Stderr.Trim());
            Assert.Equal(0, run.Exit);
            Assert.False(File.Exists(home.Sandbox.CoreLog), "the front door ran dg-core");
        }
        finally
        {
            Home.Stop(listener);
        }
    }

    [Fact]
    public async Task Run_TextWithAListenerOfAnotherVersion_ReachesDgCore()
    {
        await using var home = await Home.OpenAsync();
        using var listener = home.StartListener("0.0.1-old");
        try
        {
            await home.WaitForSocketAsync(listener);

            var run = await home.TextAsync(Version, "+alice", "hi");

            Assert.StartsWith("core argv: [phone] [text] [+alice] [hi]", run.Stdout);
            Assert.True(File.Exists(home.Sandbox.CoreLog));
        }
        finally
        {
            Home.Stop(listener);
        }
    }

    [Theory]
    [InlineData("--image", "x.png")]
    [InlineData("--vault", "item")]
    [InlineData("--phi")]
    public async Task Run_TextWithImageVaultOrPhi_ReachesDgCore(params string[] option)
    {
        await using var home = await Home.OpenAsync();

        var run = await home.TextAsync(Version, ["+alice", "hi", .. option]);

        Assert.StartsWith("core argv: [phone] [text] [+alice] [hi]", run.Stdout);
        Assert.True(File.Exists(home.Sandbox.CoreLog));
    }

    private sealed class Home : IAsyncDisposable
    {
        private readonly FrontDoorHost _host = FrontDoorHost.Shared;
        private readonly StubRelayDaemon _stub = new();
        private readonly ParityCase _entry = new("phone-text", [], Env: new Dictionary<string, string> { ["DG_BUILD_VERSION"] = Version });
        private Dictionary<string, string> _env = [];
        private DgPaths _paths = null!;

        private Home() { }

        public Sandbox Sandbox { get; } = new();

        public static async Task<Home> OpenAsync()
        {
            Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake dg-core is a POSIX script");
            var home = new Home();
            home.Sandbox.Materialize(home._entry);
            home._env = home.Sandbox.Env(home._entry, home._host, "echo");
            var script = Path.Combine(home._host.RepoRoot, "scripts", "phone-listen-e2e-seed.ts");
            var seeded = await Proc.RunAsync(
                home._host.Bun,
                [script, home._env["DG_HOME"], home._stub.Url],
                new Dictionary<string, string>
                {
                    ["PATH"] = home._env["PATH"],
                    ["HOME"] = home.Sandbox.Home,
                    ["TMPDIR"] = home._env["TMPDIR"],
                },
                home._host.RepoRoot,
                null,
                true,
                TimeSpan.FromSeconds(60)
            );
            Assert.True(seeded.Exit == 0, seeded.Stderr);
            using var document = JsonDocument.Parse(seeded.Stdout);
            home._stub.Nsec = document.RootElement.GetProperty("nsec").GetString()!;
            var seams = new Dictionary<string, string?>(home._env.Select(static e => new KeyValuePair<string, string?>(e.Key, e.Value)));
            home._paths = DgPaths.Resolve(DgPathSeams.Current(seams)).Value!;
            Directory.CreateDirectory(Path.GetDirectoryName(home._paths.PidPath)!);
            await File.WriteAllTextAsync(
                home._paths.PidPath,
                $$$"""{"pid":{{{Environment.ProcessId}}},"port":{{{home._stub.Port}}},"instanceId":"e2e","versions":{"package":"0.0.0","protocol":1}}""",
                TestContext.Current.CancellationToken
            );
            return home;
        }

        public Process StartListener(string version)
        {
            var info = new ProcessStartInfo(_host.WithCore)
            {
                WorkingDirectory = Sandbox.WorkingDirectory(_entry),
                UseShellExecute = false,
                RedirectStandardError = true,
                RedirectStandardOutput = true,
            };
            foreach (var arg in (string[])["phone", "listen"])
                info.ArgumentList.Add(arg);
            info.Environment.Clear();
            foreach (var (key, value) in _env)
                info.Environment[key] = value;
            info.Environment["DG_BUILD_VERSION"] = version;
            return Process.Start(info)!;
        }

        public async Task WaitForSocketAsync(Process listener)
        {
            var socket = Path.Combine(_paths.PhoneRoot, "listener.sock");
            for (var i = 0; i < 600 && !listener.HasExited && !File.Exists(socket); i++)
                await Task.Delay(50, TestContext.Current.CancellationToken);
            Assert.True(File.Exists(socket), "the listener never opened its socket");
        }

        public Task<RunResult> TextAsync(string version, params string[] args)
        {
            var env = new Dictionary<string, string>(_env) { ["DG_BUILD_VERSION"] = version };
            return Proc.RunAsync(_host.WithCore, ["phone", "text", .. args], env, Sandbox.WorkingDirectory(_entry), "", true, TimeSpan.FromSeconds(60));
        }

        public Task<RunResult> TextWithClosedStdoutAsync(string version, params string[] args)
        {
            var env = new Dictionary<string, string>(_env) { ["DG_BUILD_VERSION"] = version };
            return Proc.RunWithClosedStdoutAsync(_host.WithCore, ["phone", "text", .. args], env, Sandbox.WorkingDirectory(_entry));
        }

        public static void Stop(Process listener)
        {
            if (listener.HasExited)
                return;
            using var term = Process.Start("kill", ["-TERM", listener.Id.ToString()])!;
            term.WaitForExit();
            if (!listener.WaitForExit(TimeSpan.FromSeconds(20)))
                listener.Kill(entireProcessTree: true);
        }

        public async ValueTask DisposeAsync()
        {
            await _stub.DisposeAsync();
            Sandbox.Dispose();
        }
    }
}

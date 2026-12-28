using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using Dg.Core.Daemon;

namespace Dg.Daemon.Tests.Serve;

public sealed class DaemonServeTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);

    private static int DefaultPort => RepoPaths.ChatConstant("CHAT_DEFAULT_PORT");

    private static int FallbackCount => RepoPaths.ChatConstant("CHAT_PORT_FALLBACK_COUNT");

    [Theory]
    [InlineData("0")]
    [InlineData("70000")]
    [InlineData("abc")]
    public async Task Serve_DgPortNotAUsableInteger_ExitsOneWithTheBunText(string value)
    {
        await using var run = new ServeRun(value, host: new InMemoryHttpHost());

        var exit = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(1, exit);
        Assert.Contains($"dg daemon: DG_PORT must be an integer from 1 to 65535, got \"{value}\"", run.Stderr, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Serve_DgPortTakenWithNoLiveDaemon_ExitsTwoWithTheBunText()
    {
        using var occupant = new TcpListener(IPAddress.Loopback, 0);
        occupant.Start();
        var port = ((IPEndPoint)occupant.LocalEndpoint).Port;
        await using var run = new ServeRun(port.ToString(System.Globalization.CultureInfo.InvariantCulture));

        var exit = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(2, exit);
        Assert.Contains("dg daemon: no available port in the configured range (", run.Stderr, StringComparison.Ordinal);
        Assert.Null(run.PidFileNow());
    }

    [Fact]
    public async Task Serve_BindFailsWhilePidFileNamesALiveDaemon_ExitsZeroAndLeavesThePidFile()
    {
        using var rival = new StubHealthz("rival-instance");
        var port = rival.Port.ToString(System.Globalization.CultureInfo.InvariantCulture);
        await using var run = new ServeRun(port, start: false);
        var pidPath = run.PidPath;
        var seeded = new DaemonHandle(Environment.ProcessId, rival.Port, "rival-instance", new DaemonVersions("9.9.9", 1));
        PidFile.Write(pidPath, seeded);
        var before = await File.ReadAllBytesAsync(pidPath, TestContext.Current.CancellationToken);
        run.Start();

        var exit = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(0, exit);
        Assert.Equal(before, await File.ReadAllBytesAsync(pidPath, TestContext.Current.CancellationToken));
    }

    [Fact]
    public void PortCandidates_NoDgPort_AreTheDefaultPortPlusTheFallbacksInOrder()
    {
        var candidates = PortCandidates.For(new Dictionary<string, string?>());

        Assert.Equal(Enumerable.Range(DefaultPort, FallbackCount + 1), candidates);
    }

    [Fact]
    public void PortCandidates_PinnedPort_IsTheOnlyCandidate()
    {
        Assert.Equal(new[] { 4321 }, PortCandidates.For(new Dictionary<string, string?> { ["DG_PORT"] = "4321" }));
    }

    [Theory]
    [InlineData("1", 1)]
    [InlineData("65535", 65535)]
    [InlineData(" 8080 ", 8080)]
    [InlineData("\t8080\n", 8080)]
    [InlineData("+8080", 8080)]
    [InlineData("1e3", 1000)]
    [InlineData("8080.0", 8080)]
    public void PortCandidates_PinnedValueThatJsNumberReadsAsAPort_IsTheOnlyCandidate(string value, int expected)
    {
        var candidates = PortCandidates.For(new Dictionary<string, string?> { ["DG_PORT"] = value });

        Assert.Equal([expected], candidates);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("0")]
    [InlineData("-1")]
    [InlineData("65536")]
    [InlineData("8080.5")]
    [InlineData("NaN")]
    [InlineData("Infinity")]
    [InlineData("80 80")]
    [InlineData("1_000")]
    public void PortCandidates_PinnedValueThatIsNotAPort_ThrowsTheBunTextWithExitOne(string value)
    {
        var failure = Assert.Throws<Dg.Daemon.Errors.DaemonCliException>(
            () => PortCandidates.For(new Dictionary<string, string?> { ["DG_PORT"] = value })
        );

        Assert.Equal($"DG_PORT must be an integer from 1 to 65535, got \"{value}\"", failure.Message);
        Assert.Equal(Dg.Daemon.Errors.DaemonExitCodes.GeneralFailure, failure.ExitCode);
    }

    [Theory]
    [InlineData("0x1F", 31)]
    [InlineData("0b11", 3)]
    [InlineData("0o17", 15)]
    public void PortCandidates_PinnedPrefixedLiteral_ReadsAsJsNumberDoes(string value, int expected)
    {
        var candidates = PortCandidates.For(new Dictionary<string, string?> { ["DG_PORT"] = value });

        Assert.Equal([expected], candidates);
    }

    [Fact]
    public void PortCandidates_DgPortKeyPresentWithNullValue_IsTheDefaultRange()
    {
        var candidates = PortCandidates.For(new Dictionary<string, string?> { ["DG_PORT"] = null });

        Assert.Equal(Enumerable.Range(DefaultPort, FallbackCount + 1), candidates);
    }

    [Fact]
    public async Task Serve_NoDgPortAndFirstCandidateTaken_BindsTheSecondCandidate()
    {
        var host = new InMemoryHttpHost();
        host.Taking(DefaultPort);
        await using var run = new ServeRun(host: host, tweak: env => env.Remove("DG_PORT"));

        var handle = await run.WaitForPidFileAsync();

        Assert.Equal(DefaultPort + 1, host.BoundPort);
        Assert.Equal(DefaultPort + 1, handle.Port);
        var exit = await run.SignalAndWaitAsync();
        Assert.True(exit == 0, $"exit {exit}: {run.Stderr}");
    }

    [Fact]
    public async Task Serve_NoDgPortAndEveryCandidateTaken_ExitsTwoWithTheBunText()
    {
        var host = new InMemoryHttpHost();
        host.Taking([.. Enumerable.Range(DefaultPort, FallbackCount + 1)]);
        await using var run = new ServeRun(host: host, tweak: env => env.Remove("DG_PORT"));

        var exit = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(2, exit);
        Assert.Contains("dg daemon: no available port in the configured range (", run.Stderr, StringComparison.Ordinal);
        Assert.Null(host.BoundPort);
    }

    [Fact]
    public async Task Serve_WrittenPidFile_CarriesPidPortInstanceAndVersions()
    {
        await using var run = new ServeRun();

        var handle = await run.WaitForPidFileAsync();

        Assert.Equal(Environment.ProcessId, handle.Pid);
        Assert.Equal(run.Port, handle.Port);
        Assert.False(string.IsNullOrEmpty(handle.InstanceId));
        Assert.Equal(RepoPaths.StatusPackageVersion(), handle.Versions.Package);
        Assert.Equal(RepoPaths.ChatConstant("CHAT_PROTOCOL_VERSION"), handle.Versions.Protocol);
        using var health = JsonDocument.Parse(await run.GetAsync("/healthz"));
        Assert.Equal(handle.InstanceId, health.RootElement.GetProperty("instanceId").GetString());
    }

    [Fact]
    public async Task Serve_TwoStarts_GiveTwoInstanceIdsAndTheSameDaemonId()
    {
        await using var first = new ServeRun();
        var firstHandle = await first.WaitForPidFileAsync();
        using var firstHealth = JsonDocument.Parse(await first.GetAsync("/healthz"));
        await first.SignalAndWaitAsync();
        await using var second = new ServeRun(tweak: env => CopyHome(first.Env, env));

        var secondHandle = await second.WaitForPidFileAsync();
        using var secondHealth = JsonDocument.Parse(await second.GetAsync("/healthz"));

        Assert.NotEqual(firstHandle.InstanceId, secondHandle.InstanceId);
        Assert.Equal(
            firstHealth.RootElement.GetProperty("daemonId").GetString(),
            secondHealth.RootElement.GetProperty("daemonId").GetString()
        );
    }

    [Fact]
    public async Task Serve_Sigterm_ExitsZeroAndRemovesItsOwnPidFile()
    {
        await using var run = new ServeRun();
        await run.WaitForPidFileAsync();

        var exit = await run.SignalAndWaitAsync("SIGTERM");

        Assert.Equal(0, exit);
        Assert.Null(run.PidFileNow());
    }

    [Fact]
    public async Task Serve_SigtermBeforeTheRuntimeRuns_ExitsZeroAndRemovesItsOwnPidFile()
    {
        await using var run = new ServeRun(signalOnSubscribe: "SIGTERM");

        var exit = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(0, exit);
        Assert.Null(run.PidFileNow());
    }

    [Fact]
    public async Task Serve_SigtermBeforeTheRuntimeRuns_StartsNoAutostartService()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the service is a POSIX shell command");
        var marker = Path.Combine(Path.GetTempPath(), $"dg-autostart-{Guid.NewGuid():N}");
        await using var run = new ServeRun(start: false, signalOnSubscribe: "SIGTERM");
        var paths = FakeCoreRunner.PathsOf(run.Env);
        Directory.CreateDirectory(Path.GetDirectoryName(paths.DaemonConfigPath)!);
        var config = new System.Text.Json.Nodes.JsonObject
        {
            ["jobsVersion"] = 2,
            ["jobs"] = new System.Text.Json.Nodes.JsonObject
            {
                ["svc"] = new System.Text.Json.Nodes.JsonObject
                {
                    ["continuous"] = true,
                    ["argv"] = new System.Text.Json.Nodes.JsonArray("/bin/sh", "-c", $"touch '{marker}'; sleep 30"),
                    ["cwd"] = Path.GetTempPath(),
                    ["enabled"] = true,
                },
            },
        };
        File.WriteAllText(paths.DaemonConfigPath, config.ToJsonString());
        run.Start();

        var exit = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);
        await Task.Delay(500, TestContext.Current.CancellationToken);

        Assert.Equal(0, exit);
        Assert.False(File.Exists(marker));
        Assert.DoesNotContain(run.LogLines(), line => line.Contains("service svc", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Serve_PidFileNamesAnotherInstance_StaysAfterSigint()
    {
        await using var run = new ServeRun();
        await run.WaitForPidFileAsync();
        var other = new DaemonHandle(Environment.ProcessId, run.Port, "someone-else", new DaemonVersions("9.9.9", 1));
        PidFile.Write(run.PidPath, other);

        var exit = await run.SignalAndWaitAsync("SIGINT");

        Assert.Equal(0, exit);
        Assert.Equal("someone-else", run.PidFileNow()?.InstanceId);
    }

    [Fact]
    public async Task Serve_SecondSignalDuringShutdown_StillExitsZeroOnce()
    {
        await using var run = new ServeRun();
        await run.WaitForPidFileAsync();

        run.Signals.Raise("SIGTERM");
        run.Signals.Raise("SIGTERM");
        var exit = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(0, exit);
        Assert.Null(run.PidFileNow());
    }

    private sealed class FailingHost(Func<Task> serve) : IHttpHost
    {
        public void Bind(int port) { }

        public Task ServeAsync(IDaemonHandler handler, CancellationToken ct) => serve();

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    public static TheoryData<string, string> HostFailures =>
        new()
        {
            { "faulted", "the HTTP host failed: listener broke" },
            { "synchronous-throw", "the HTTP host failed: listener broke" },
            { "early-return", "the HTTP host stopped before shutdown" },
        };

    [Theory]
    [MemberData(nameof(HostFailures))]
    public async Task Serve_HttpHostFailsOrReturnsEarly_ExitsOneRemovesItsPidFileAndLogsOneLine(string mode, string expected)
    {
        Task Script() =>
            mode switch
            {
                "faulted" => Task.FromException(new IOException("listener broke")),
                "synchronous-throw" => throw new IOException("listener broke"),
                _ => Task.CompletedTask,
            };
        await using var run = new ServeRun(host: new FailingHost(Script));

        var exit = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(1, exit);
        Assert.Null(run.PidFileNow());
        var lines = run.LogLines().Where(line => line.Contains("the HTTP host", StringComparison.Ordinal)).ToArray();
        var line = Assert.Single(lines);
        Assert.Contains(expected, line, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Serve_WslWithNatNetworking_ExitsThreeWithTheBunTextAndBindsNothing()
    {
        var host = new InMemoryHttpHost();
        await using var run = new ServeRun(isWsl: () => true, host: host, tweak: env => env["DG_WSL_NETWORKING_MODE"] = "nat");

        var exit = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(3, exit);
        Assert.Contains("dg daemon refuses to start on WSL in NAT networking mode", run.Stderr, StringComparison.Ordinal);
        Assert.Contains(".wslconfig", run.Stderr, StringComparison.Ordinal);
        Assert.Contains("networkingMode=mirrored", run.Stderr, StringComparison.Ordinal);
        Assert.Null(host.BoundPort);
        Assert.Null(run.PidFileNow());
    }

    [Fact]
    public async Task Serve_WslWithMirroredNetworking_StartsAndReportsTheMode()
    {
        await using var run = new ServeRun(isWsl: () => true, tweak: env => env["DG_WSL_NETWORKING_MODE"] = "mirrored");
        await run.WaitForPidFileAsync();

        using var status = JsonDocument.Parse(await run.GetAsync("/status"));

        Assert.Equal("mirrored", status.RootElement.GetProperty("wslNetworkingMode").GetString());
    }

    [Fact]
    public async Task Serve_ClientAbortsBeforeTheAnswer_KeepsServingTheNextRequest()
    {
        var host = new InMemoryHttpHost();
        await using var run = new ServeRun(host: host);
        await run.WaitForPidFileAsync();
        var head = new DaemonRequest(
            "GET",
            "/healthz",
            new Dictionary<string, string> { ["Host"] = $"127.0.0.1:{run.Port}" },
            ReadOnlyMemory<byte>.Empty
        );
        using var abort = new CancellationTokenSource();
        var doomed = host.SendAsync(head, abort.Token);
        await abort.CancelAsync();
        await Task.WhenAny(doomed, Task.Delay(1000, TestContext.Current.CancellationToken));

        var next = await host.SendAsync(head, TestContext.Current.CancellationToken).WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(200, next.Status);
        Assert.False(run.Exit.IsCompleted);
    }

    private static void CopyHome(Dictionary<string, string?> from, Dictionary<string, string?> to)
    {
        foreach (var key in new[] { "HOME", "USERPROFILE", "DG_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR", "DG_PATH_FENCE" })
            to[key] = from[key];
    }
}

using System.Diagnostics;
using System.Text;
using System.Text.Json;
using Dg.Core.Paths;
using Dg.Parity.Tests.Harness;
using Dg.Phone.Vault;

namespace Dg.Parity.Tests;

public sealed class PhoneListenerEndToEndTests
{
    private const string Version = "9.9.9-front";
    private const string SessionId = "e2e-session";
    private const string SessionToken = "e2e-session-token";
    private const string CaptureScript = "#!/bin/sh\ncat >> \"$1\"\nprintf '\\n' >> \"$1\"\n";

    [Fact]
    public async Task Run_PhoneListenWithAHook_StaysNativeAndHandsTheHookTheBunPayload()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the capture script and the fake dg-core are POSIX scripts");
        var host = FrontDoorHost.Shared;
        using var sandbox = new Sandbox();
        await using var stub = new StubRelayDaemon();
        var entry = new ParityCase(
            "phone-listen-e2e",
            [],
            Env: new Dictionary<string, string> { ["DG_BUILD_VERSION"] = Version },
            Bin: new Dictionary<string, string> { ["capture"] = CaptureScript }
        );
        sandbox.Materialize(entry);
        var env = sandbox.Env(entry, host, "echo");
        var (seed, paths) = await PrepareAsync(host, sandbox, entry, env, stub);
        var startedAt = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var capture = Path.Combine(sandbox.Root, "captured");
        var info = new ProcessStartInfo(host.WithCore)
        {
            WorkingDirectory = sandbox.WorkingDirectory(entry),
            UseShellExecute = false,
            RedirectStandardError = true,
            RedirectStandardOutput = true,
        };
        foreach (var arg in new[] { "agent", "phone", "listen", "--on-message", Path.Combine(sandbox.Root, "bin", "capture"), capture, "--on-message-timeout", "5" })
            info.ArgumentList.Add(arg);
        info.Environment.Clear();
        foreach (var (key, value) in env)
            info.Environment[key] = value;
        using var listener = Process.Start(info)!;
        var stdout = listener.StandardOutput.ReadToEndAsync(TestContext.Current.CancellationToken);
        var stderr = listener.StandardError.ReadToEndAsync(TestContext.Current.CancellationToken);
        var pidFile = Path.Combine(paths.PhoneRoot, "listener.pid");

        try
        {
            var delivered = await WaitAsync(() => File.Exists(capture) && File.ReadAllText(capture).EndsWith('\n'), listener);
            Assert.True(delivered, $"the hook never ran; stdout: {(listener.HasExited ? await stdout : "")}; stderr: {(listener.HasExited ? await stderr : "")}");
            Assert.False(listener.HasExited);
            using var pid = JsonDocument.Parse(await File.ReadAllTextAsync(pidFile, TestContext.Current.CancellationToken));
            Assert.Equal(Version, pid.RootElement.GetProperty("version").GetString());
            Assert.Equal(listener.Id, pid.RootElement.GetProperty("pid").GetInt32());
            Assert.Equal(
                [Path.Combine(sandbox.Root, "bin", "capture"), capture],
                pid.RootElement.GetProperty("hook").GetProperty("argv").EnumerateArray().Select(static a => a.GetString())
            );
        }
        finally
        {
            if (!listener.HasExited)
            {
                using var term = Process.Start("kill", ["-TERM", listener.Id.ToString()])!;
                await term.WaitForExitAsync(TestContext.Current.CancellationToken);
                using var limit = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
                limit.CancelAfter(TimeSpan.FromSeconds(20));
                try
                {
                    await listener.WaitForExitAsync(limit.Token);
                }
                catch (OperationCanceledException)
                {
                    listener.Kill(entireProcessTree: true);
                }
            }
        }

        Assert.Equal(0, listener.ExitCode);
        Assert.False(File.Exists(sandbox.CoreLog), "the front door ran dg-core");
        AssertVaultKeysMadeThroughTheSession(stub.Requests, startedAt);
        Assert.False(File.Exists(pidFile));
        var payloads = File.ReadAllText(capture).Split('\n', StringSplitOptions.RemoveEmptyEntries);
        Assert.True(
            seed.ExpectedPayloads.SequenceEqual(payloads),
            $"expected {string.Join(" | ", seed.ExpectedPayloads)} but the hook read {string.Join(" | ", payloads)}"
        );
        Assert.Equal("", await stderr);
    }

    [Fact]
    public async Task Run_PhoneListenOnADefaultPhoneDb_RunsDgCoreWithTheArgvUnchanged()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake dg-core is a POSIX script");
        var host = FrontDoorHost.Shared;
        using var sandbox = new Sandbox();
        await using var stub = new StubRelayDaemon();
        var entry = new ParityCase(
            "phone-listen-default-roster",
            [],
            Env: new Dictionary<string, string> { ["DG_BUILD_VERSION"] = Version }
        );
        sandbox.Materialize(entry);
        var env = sandbox.Env(entry, host, "echo");
        var (_, paths) = await PrepareAsync(host, sandbox, entry, env, stub, rosterDefault: true);
        string[] argv = ["agent", "phone", "listen", "--on-message", "true"];

        var run = await Proc.RunAsync(host.WithCore, argv, env, sandbox.WorkingDirectory(entry), "");

        Assert.StartsWith($"core argv:{string.Concat(argv.Select(a => $" [{a}]"))}\n", run.Stdout, StringComparison.Ordinal);
        Assert.Equal("", run.Stderr);
        Assert.True(File.Exists(sandbox.CoreLog), "the front door did not run dg-core");
        Assert.False(File.Exists(Path.Combine(paths.PhoneRoot, "listener.pid")));
    }

    private static async Task<(Seed Seed, DgPaths Paths)> PrepareAsync(
        FrontDoorHost host,
        Sandbox sandbox,
        ParityCase entry,
        Dictionary<string, string> env,
        StubRelayDaemon stub,
        bool rosterDefault = false
    )
    {
        var seed = await SeedAsync(host, sandbox, env, stub.Url, rosterDefault);
        stub.Nsec = seed.Nsec;
        stub.Wrap = seed.WrapJson;
        var seams = new Dictionary<string, string?>(env.Select(static e => new KeyValuePair<string, string?>(e.Key, e.Value)));
        var paths = DgPaths.Resolve(DgPathSeams.Current(seams)).Value!;
        Directory.CreateDirectory(Path.GetDirectoryName(paths.PidPath)!);
        await File.WriteAllTextAsync(
            paths.PidPath,
            $$$"""{"pid":{{{Environment.ProcessId}}},"port":{{{stub.Port}}},"instanceId":"e2e","versions":{"package":"0.0.0","protocol":1}}""",
            TestContext.Current.CancellationToken
        );
        Directory.CreateDirectory(paths.SessionsDir);
        await File.WriteAllTextAsync(
            Path.Combine(paths.SessionsDir, $"{SessionId}.json"),
            $$$"""{"sessionId":"{{{SessionId}}}","token":"{{{SessionToken}}}","cwd":{{{Quote(sandbox.WorkingDirectory(entry))}}},"agentIdentity":"agent"}""",
            TestContext.Current.CancellationToken
        );
        return (seed, paths);
    }

    private static void AssertVaultKeysMadeThroughTheSession(IReadOnlyList<StubRequest> requests, long startedAt)
    {
        var sets = requests.Where(static r => r.Operation == "set").ToList();
        var endedAt = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var names = sets.Select(static r => r.Name).ToList();
        Assert.True(
            names.SequenceEqual(PeriodKeyNames(startedAt)) || names.SequenceEqual(PeriodKeyNames(endedAt)),
            $"the vault keys made were {string.Join(", ", names)}"
        );
        Assert.All(
            requests.Where(static r => r.Operation is "set" or "grant"),
            static r =>
            {
                Assert.Equal(SessionId, r.SessionId);
                Assert.Equal(SessionToken, r.SessionToken);
                Assert.Null(r.GrantPrefix);
            }
        );
        Assert.Contains(requests, static r => r is { Operation: "grant", Prefix: "phone-vault" });
        Assert.Contains(
            requests,
            static r => r is { Operation: "get", Name: "phone-friend/default/nostr-key", GrantPrefix: "phone-friend", SessionId: null }
        );
    }

    private static string[] PeriodKeyNames(long at) =>
        [VaultNames.KeyName(KeyPeriods.Of(at)), VaultNames.KeyName(KeyPeriods.Of(at, 1))];

    private static string Quote(string text) =>
        $"\"{text.Replace("\\", "\\\\", StringComparison.Ordinal).Replace("\"", "\\\"", StringComparison.Ordinal)}\"";

    private static async Task<bool> WaitAsync(Func<bool> done, Process listener)
    {
        for (var i = 0; i < 600 && !listener.HasExited; i++)
        {
            if (done())
                return true;
            await Task.Delay(50, TestContext.Current.CancellationToken);
        }
        return done();
    }

    private static async Task<Seed> SeedAsync(FrontDoorHost host, Sandbox sandbox, Dictionary<string, string> env, string relayUrl, bool rosterDefault = false)
    {
        var script = Path.Combine(host.RepoRoot, "scripts", "phone-listen-e2e-seed.ts");
        var run = await Proc.RunAsync(
            host.Bun,
            rosterDefault ? [script, env["DG_HOME"], relayUrl, "--roster-default"] : [script, env["DG_HOME"], relayUrl],
            new Dictionary<string, string>
            {
                ["PATH"] = env["PATH"],
                ["HOME"] = sandbox.Home,
                ["TMPDIR"] = env["TMPDIR"],
            },
            host.RepoRoot,
            null,
            true,
            TimeSpan.FromSeconds(60)
        );
        Assert.True(run.Exit == 0, run.Stderr);
        using var document = JsonDocument.Parse(run.Stdout);
        var root = document.RootElement;
        return new Seed(
            root.GetProperty("nsec").GetString()!,
            root.GetProperty("wrapJson").GetString()!,
            [.. root.GetProperty("expectedPayloads").EnumerateArray().Select(static p => p.GetString()!)]
        );
    }

    private sealed record Seed(string Nsec, string WrapJson, string[] ExpectedPayloads);
}

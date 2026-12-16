using System.Text.Json;
using Dg.Core.Daemon;

namespace Dg.Daemon.Tests.Commands;

public sealed class LifecycleFixtureReplayTests
{
    public static TheoryData<string> Names() => CommandFixtures.Names();

    [Fact]
    public void Fixtures_HoldTheRowsTheContractNamesAndNoDuplicateName()
    {
        var names = CommandFixtures.All().Select(item => item.Name).ToArray();

        Assert.All(CommandFixtures.RequiredNames, required => Assert.Contains(required, names));
        Assert.Equal(names.Length, names.Distinct(StringComparer.Ordinal).Count());
    }

    [Theory]
    [MemberData(nameof(Names))]
    public async Task Run_FixtureArgvInTheFixtureHome_GivesTheBunStdoutStderrAndExitCode(string name)
    {
        var item = CommandFixtures.All().Single(candidate => candidate.Name == name);
        using var rig = new LifecycleRig(item.Platform);
        using var daemon = StartDaemon(item);
        var port = daemon?.Port ?? StubDaemon.ClosedPort();
        var tokens = new Tokens(rig, port);
        Seed(rig, item, tokens, daemon is null ? port : daemon.Port);

        var exit = await rig.RunAsync([.. item.Argv.Select(arg => tokens.Apply(arg))]);

        var expect = item.Expect;
        Assert.Equal(tokens.Apply(expect.GetProperty("stdout").GetString()!), rig.Stdout);
        Assert.Equal(tokens.Apply(expect.GetProperty("stderr").GetString()!), rig.Stderr);
        Assert.Equal(expect.GetProperty("exit").GetInt32(), exit);
        AssertSideEffects(rig, expect, tokens);
    }

    private static StubDaemon? StartDaemon(CommandCase item)
    {
        if (!item.Has("daemon"))
            return null;
        var daemon = item.Body.GetProperty("daemon");
        var instance = daemon.TryGetProperty("instanceId", out var id) ? id.GetString()! : LifecycleRig.Instance;
        var routes = daemon.TryGetProperty("routes", out var map) ? map.EnumerateObject().ToDictionary(route => route.Name, route => new StubReply(route.Value.GetProperty("status").GetInt32(), route.Value.GetProperty("body").GetString()!), StringComparer.Ordinal) : [];
        return StubDaemon.Healthy(instance, request => routes.GetValueOrDefault(request.Path));
    }

    private static void Seed(LifecycleRig rig, CommandCase item, Tokens tokens, int port)
    {
        if (item.Body.TryGetProperty("env", out var env))
            foreach (var pair in env.EnumerateObject())
                rig.Env[pair.Name] = pair.Value.ValueKind == JsonValueKind.Null ? null : tokens.Apply(pair.Value.GetString()!);
        if (item.Has("home"))
        {
            var home = item.Body.GetProperty("home");
            if (home.TryGetProperty("pidFile", out var pid) && pid.ValueKind == JsonValueKind.Object)
                rig.WritePidFile(new DaemonHandle(pid.GetProperty("pid").GetDouble(), port, pid.GetProperty("instanceId").GetString()!, new DaemonVersions(pid.GetProperty("version").GetString()!, pid.GetProperty("protocol").GetDouble())));
            if (home.TryGetProperty("ownerToken", out var owner) && owner.ValueKind == JsonValueKind.String)
            {
                Directory.CreateDirectory(rig.Paths.DaemonDir);
                File.WriteAllText(OwnerToken.PathFor(rig.Paths), owner.GetString()!);
            }
            if (home.TryGetProperty("pinnedOrigin", out var pin) && pin.ValueKind == JsonValueKind.String)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(rig.Paths.DaemonConfigPath)!);
                File.WriteAllText(rig.Paths.DaemonConfigPath, $$"""{"pinnedOrigin":"{{pin.GetString()}}"}""");
            }
            if (home.TryGetProperty("program", out var program) && program.ValueKind == JsonValueKind.True)
                rig.WriteProgram();
            if (home.TryGetProperty("files", out var files))
                foreach (var file in files.EnumerateArray())
                {
                    var path = tokens.Apply(file.GetProperty("path").GetString()!);
                    Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                    File.WriteAllBytes(path, file.TryGetProperty("base64", out var bytes) ? Convert.FromBase64String(bytes.GetString()!) : System.Text.Encoding.UTF8.GetBytes(tokens.Apply(file.GetProperty("text").GetString()!)));
                }
        }
        if (!item.Has("seams"))
            return;
        var seams = item.Body.GetProperty("seams");
        if (seams.TryGetProperty("alive", out var alive))
            foreach (var pid in alive.EnumerateArray())
                rig.Control.Alive.Add(pid.GetInt32());
        var survives = seams.TryGetProperty("survivesSignals", out var flag) && flag.GetBoolean();
        rig.Control.OnSend = (target, signal) =>
        {
            if (!survives && signal is ProcessSignal.Term or ProcessSignal.Kill)
                rig.Control.Alive.Remove(Math.Abs(target));
            return null;
        };
        if (seams.TryGetProperty("identify", out var identify))
        {
            var verdict = identify.GetString() switch
            {
                "ours" => DaemonOwnership.Ours,
                "foreign" => DaemonOwnership.Foreign,
                _ => DaemonOwnership.Unknown,
            };
            rig.Identify = (_, _) => verdict;
        }
        var replies = seams.TryGetProperty("run", out var run) ? run.EnumerateArray().ToArray() : [];
        var launch = seams.TryGetProperty("launch", out var launched) && launched.ValueKind == JsonValueKind.Object ? launched : (JsonElement?)null;
        Func<int> appear = () =>
        {
            if (launch is not { } spec)
                return 31337;
            var pid = spec.GetProperty("pid").GetInt32();
            rig.WritePidFile(new DaemonHandle(pid, port, spec.GetProperty("instanceId").GetString()!, new DaemonVersions(spec.GetProperty("version").GetString()!, 1)));
            return pid;
        };
        rig.OnLaunch = _ => appear();
        rig.Runner.Reply = argv =>
        {
            var line = string.Join(' ', argv);
            foreach (var reply in replies)
                if (line.StartsWith(tokens.Apply(reply.GetProperty("match").GetString()!), StringComparison.Ordinal))
                    return new Dg.Daemon.Autostart.RunResult(reply.GetProperty("code").GetInt32(), tokens.Apply(reply.GetProperty("stdout").GetString()!), tokens.Apply(reply.GetProperty("stderr").GetString()!));
            if (launch is not null && argv[0] is "systemctl" or "launchctl" or "schtasks")
                appear();
            return new Dg.Daemon.Autostart.RunResult(0, "", "");
        };
    }

    private static void AssertSideEffects(LifecycleRig rig, JsonElement expect, Tokens tokens)
    {
        if (expect.TryGetProperty("signals", out var signals))
            Assert.Equal(
                signals.EnumerateArray().Select(value => value.GetString()!).ToArray(),
                rig.Control.Signals.Select(call => $"{call.Pid} {(call.Signal == ProcessSignal.Term ? "SIGTERM" : "SIGKILL")}").ToArray()
            );
        if (expect.TryGetProperty("taskkills", out var kills))
            Assert.Equal(
                kills.EnumerateArray().Select(value => value.GetString()!).ToArray(),
                rig.Control.Taskkills.Select(call => call.Tree ? $"{call.Pid} /T /F" : $"{call.Pid} /F").ToArray()
            );
        if (expect.TryGetProperty("ran", out var ran))
            Assert.Equal(
                ran.EnumerateArray().Select(argv => argv.EnumerateArray().Select(word => tokens.Apply(word.GetString()!)).ToArray()).ToArray(),
                rig.Runner.Ran.ToArray()
            );
        if (expect.TryGetProperty("files", out var files))
            foreach (var file in files.EnumerateObject())
            {
                var path = tokens.Apply(file.Name);
                if (file.Value.TryGetProperty("absent", out var absent) && absent.GetBoolean())
                {
                    Assert.False(File.Exists(path), path);
                    continue;
                }
                Assert.Equal(
                    file.Value.TryGetProperty("base64", out var bytes) ? tokens.ApplyUtf16(Convert.FromBase64String(bytes.GetString()!)) : System.Text.Encoding.UTF8.GetBytes(tokens.Apply(file.Value.GetProperty("text").GetString()!, path.EndsWith(".service", StringComparison.Ordinal) ? Tokens.SystemdPath : null)),
                    File.ReadAllBytes(path)
                );
                if (file.Value.TryGetProperty("mode", out var mode) && !OperatingSystem.IsWindows())
                    Assert.Equal((UnixFileMode)Convert.ToInt32(mode.GetString(), 8), File.GetUnixFileMode(path));
            }
    }
}

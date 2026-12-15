using System.Collections.Immutable;
using System.Text;
using System.Text.Json;
using Dg.Core.Daemon;
using Dg.Daemon.Commands;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Commands;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class JobFixtureReplayTests
{
    public static TheoryData<string> Names() => CommandFixtures.JobNames();

    private sealed class EmptyStore : IJobStore
    {
        public StoredJob? JobByLabel(string label) => null;

        public ImmutableArray<StoredJob> UnmovedJobs() => [];

        public bool DeleteJob(string id) => false;

        public void Dispose() { }
    }

    private static JobHost HostOf(LifecycleRig rig) =>
        new()
        {
            Lifecycle = rig.Host,
            Loopback = new LoopbackHttp(),
            OpenStore = () => new EmptyStore(),
            StoreAvailable = () => true,
            IsTerminal = () => false,
            ReadLine = (_, _) => ValueTask.FromResult<string?>(null),
            OnInterrupt = _ => new MemoryStream(),
            Delay = (_, _) => Task.CompletedTask,
            Zone = TimeZoneInfo.Utc,
        };

    [Fact]
    public void JobFixtures_HoldEveryRequiredRowAndNoDuplicateName()
    {
        var names = CommandFixtures.All().Where(item => CommandFixtures.IsJob(item.Name)).Select(item => item.Name).ToArray();

        Assert.All(CommandFixtures.RequiredNames.Where(CommandFixtures.IsJob), required => Assert.Contains(required, names));
        Assert.Equal(names.Length, names.Distinct(StringComparer.Ordinal).Count());
    }

    [Theory]
    [MemberData(nameof(Names))]
    public async Task JobVerb_FixtureArgvInTheFixtureHome_GivesTheBunStdoutStderrExitCodeAndConfigBytes(string name)
    {
        Assert.SkipUnless(!OperatingSystem.IsWindows(), "the fixture homes rely on POSIX modes");
        var item = CommandFixtures.All().Single(candidate => candidate.Name == name);
        using var rig = new LifecycleRig();
        var tokens = new Tokens(rig, StubDaemon.ClosedPort());
        Seed(rig, item, tokens);

        var exit = await rig.RunWithAsync(handlers => JobVerbs.Register(handlers, () => HostOf(rig)), [.. item.Argv.Select(arg => tokens.Apply(arg))]);

        var expect = item.Expect;
        Assert.Equal(tokens.Apply(expect.GetProperty("stdout").GetString()!), rig.Stdout);
        Assert.Equal(tokens.Apply(expect.GetProperty("stderr").GetString()!), rig.Stderr);
        Assert.Equal(expect.GetProperty("exit").GetInt32(), exit);
        foreach (var file in expect.GetProperty("files").EnumerateObject())
        {
            var path = tokens.Apply(file.Name);
            if (file.Value.TryGetProperty("absent", out var absent) && absent.GetBoolean())
                Assert.False(File.Exists(path), path);
            else
                Assert.Equal(Encoding.UTF8.GetBytes(tokens.Apply(file.Value.GetProperty("text").GetString()!)), File.ReadAllBytes(path));
        }
    }

    private static void Seed(LifecycleRig rig, CommandCase item, Tokens tokens)
    {
        var home = item.Body.GetProperty("home");
        if (home.TryGetProperty("config", out var config))
        {
            Directory.CreateDirectory(rig.Paths.DaemonDir);
            File.SetUnixFileMode(rig.Paths.DaemonDir, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            File.WriteAllText(rig.Paths.DaemonConfigPath, tokens.Apply(config.GetRawText()));
        }
        if (home.TryGetProperty("logs", out var logs))
            foreach (var log in logs.EnumerateObject())
            {
                Directory.CreateDirectory(rig.Paths.LogDir);
                File.WriteAllText(Path.Combine(rig.Paths.LogDir, $"service-{log.Name}.log"), log.Value.GetString()!);
            }
        if (home.TryGetProperty("files", out var files))
            foreach (var file in files.EnumerateArray())
            {
                var path = tokens.Apply(file.GetProperty("path").GetString()!);
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                File.WriteAllText(path, tokens.Apply(file.GetProperty("text").GetString()!));
                if (file.TryGetProperty("mode", out var mode))
                    File.SetUnixFileMode(path, (UnixFileMode)Convert.ToInt32(mode.GetString(), 8));
            }
    }
}

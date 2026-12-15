using System.Text.Json;
using System.Text.Json.Nodes;
using static Dg.Parity.Tests.Daemon.JobVerbRig;

namespace Dg.Parity.Tests.Daemon;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class NativeJobWorkflowTests
{
    [Fact]
    public async Task Job_AddEnableLogsStopRemove_RunAgainstANativeDaemonWithNoDgCore()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        SeedConfig(home);
        var port = NativeHome.FreePort();
        var daemon = home.Start(port);
        try
        {
            var handle = await daemon.WaitForPidFileAsync(home.Paths.PidPath);
            var pid = handle.GetProperty("pid").GetInt32();
            Assert.Equal(Path.GetFullPath(home.Install), File.ResolveLinkTarget($"/proc/{pid}/exe", true)!.FullName);

            var added = await NativeAsync(home, port, ["job", "add", "--name", "x", "--continuous", "--cwd", Root, "--", "/bin/sh", "-c", "echo hello-from-job; exec sleep 300"]);
            var enabled = await NativeAsync(home, port, ["job", "enable", "x"]);
            await WaitUntilAsync(() => File.Exists(LogFile(home, "x")) && File.ReadAllText(LogFile(home, "x")).Contains("hello-from-job", StringComparison.Ordinal), "job output in its log");
            var logs = await NativeAsync(home, port, ["job", "logs", "x"]);
            var status = await NativeAsync(home, port, ["job", "status", "x", "--json"]);
            var stopped = await NativeAsync(home, port, ["job", "stop", "x"]);
            var removed = await NativeAsync(home, port, ["job", "remove", "x"]);

            Assert.Equal(0, added.Exit);
            Assert.Equal(0, enabled.Exit);
            Assert.Equal(0, logs.Exit);
            Assert.Equal("hello-from-job\n", logs.Stdout);
            Assert.Equal(0, status.Exit);
            Assert.Equal("running", JsonDocument.Parse(status.Stdout).RootElement.GetProperty("jobs").EnumerateArray().Single().GetProperty("state").GetString());
            Assert.Equal(0, stopped.Exit);
            Assert.Equal(0, removed.Exit);
            Assert.Null(JsonNode.Parse(ConfigText(home))!["jobs"]!["x"]);
            Assert.All(home.ShimCalls, call => Assert.Equal("daemon __prestart", call));
        }
        finally
        {
            await daemon.StopAsync();
        }
    }
}

using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Output;

namespace Dg.Core.Tests.Daemon;

public sealed class DaemonResolverTests
{
    private const string InstanceId = "instance-a";

    private sealed class Answering(Func<int, LoopbackResponse> reply) : ILoopbackHttp
    {
        public List<(int Port, string Path, string Host)> Calls { get; } = [];

        public Task<LoopbackResponse> GetAsync(int port, string path, string hostHeader, TimeSpan timeout, CancellationToken cancellationToken)
        {
            Calls.Add((port, path, hostHeader));
            return Task.FromResult(reply(port));
        }
    }

    private sealed class Probing(params int[] alive) : IProcessControl
    {
        public SignalResult Send(int pid, ProcessSignal signal) =>
            Array.IndexOf(alive, pid) >= 0 ? SignalResult.Delivered : SignalResult.NoSuchProcess;

        public void Taskkill(int pid, bool tree) => throw new InvalidOperationException("no taskkill expected");
    }

    private static Answering Live() => new(_ => new LoopbackResponse(200, Encoding.UTF8.GetBytes($$"""{"instanceId":"{{InstanceId}}"}""")));

    private static Answering Silent() => new(_ => throw new IOException("connection refused"));

    private static DaemonHandle Handle(int pid = 4242) => new(pid, 4711, InstanceId, new DaemonVersions("1.2.3", 1));

    private static async Task<(LiveDaemon? Result, string Text)> ResolveAsync(DaemonTestHome home, IProcessControl control, ILoopbackHttp http)
    {
        var stream = new MemoryStream();
        var result = await DaemonResolver.ResolveLiveAsync(home.Paths, control, new OutputWriter(stream), http, TestContext.Current.CancellationToken);
        return (result, Encoding.UTF8.GetString(stream.ToArray()));
    }

    [Fact]
    public async Task ResolveLiveAsync_NoPidFile_ReturnsNullAndPrintsNoLiveDaemon()
    {
        using var home = new DaemonTestHome();

        var (result, text) = await ResolveAsync(home, new Probing(), Live());

        Assert.Null(result);
        Assert.Equal("dg daemon: no live daemon\n", text);
    }

    [Fact]
    public async Task ResolveLiveAsync_DaemonThatAnswersHealthz_IsLiveAndPrintsNothing()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle());
        var http = Live();

        var (result, text) = await ResolveAsync(home, new Probing(), http);

        Assert.Equal(new LiveDaemon(Handle(), true), result);
        Assert.Equal("", text);
        Assert.Equal([(4711, "/healthz", "127.0.0.1:4711")], http.Calls);
    }

    [Fact]
    public async Task ResolveLiveAsync_RunningPidThatDoesNotAnswer_IsNotLiveAndKeepsThePidFile()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle());

        var (result, text) = await ResolveAsync(home, new Probing(4242), Silent());

        Assert.Equal(new LiveDaemon(Handle(), false), result);
        Assert.Equal("", text);
        Assert.True(File.Exists(home.Paths.PidPath));
    }

    [Fact]
    public async Task ResolveLiveAsync_DeadPid_RemovesThePidFileAndSaysSo()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle());

        var (result, text) = await ResolveAsync(home, new Probing(), Silent());

        Assert.Null(result);
        Assert.Equal("dg daemon: no live daemon (stale pid file removed)\n", text);
        Assert.False(File.Exists(home.Paths.PidPath));
    }

    [Fact]
    public async Task ResolveLiveAsync_NewDaemonWritesItsPidFileDuringTheProbe_KeepsTheNewPidFile()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle());
        var replacement = new DaemonHandle(5555, 4712, "instance-b", new DaemonVersions("1.2.3", 1));
        var http = new Answering(_ =>
        {
            PidFile.Write(home.Paths.PidPath, replacement);
            throw new IOException("connection refused");
        });

        var (result, text) = await ResolveAsync(home, new Probing(), http);

        Assert.Null(result);
        Assert.Equal("dg daemon: no live daemon (stale pid file removed)\n", text);
        Assert.True(File.Exists(home.Paths.PidPath));
        Assert.Equal(replacement, PidFile.Read(home.Paths.PidPath));
    }
}

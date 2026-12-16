using System.Diagnostics;
using System.Text;
using Dg.Core.Process;

namespace Dg.Core.Tests.Process;

[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class CaptureReaderCollection
{
    public const string Name = "capture-readers";
}

[Collection(CaptureReaderCollection.Name)]
public sealed class ProcessLauncherReaderTests
{
    private static readonly TimeSpan Starved = TimeSpan.FromMilliseconds(1500);

    private static ProcessStart WritesBothStreams() =>
        OperatingSystem.IsWindows()
            ? new ProcessStart("cmd", ["/c", "echo out& echo err 1>&2"])
            : new ProcessStart("sh", ["-c", "printf 'out\n'; printf 'err\n' >&2"]);

    private static string Text(ReadOnlyMemory<byte> bytes) => Encoding.UTF8.GetString(bytes.Span).Trim();

    [Fact]
    public void Capture_ThreadPoolSaturatedPastTheGrace_StillReadsBothStreamsInFull()
    {
        ThreadPool.GetMinThreads(out var floor, out _);
        var release = new ManualResetEventSlim();
        var occupied = new CountdownEvent(floor);
        for (var i = 0; i < floor + Environment.ProcessorCount * 4; i++)
        {
            ThreadPool.UnsafeQueueUserWorkItem(
                _ =>
                {
                    if (occupied.CurrentCount > 0)
                    {
                        try
                        {
                            occupied.Signal();
                        }
                        catch (InvalidOperationException) { }
                    }
                    release.Wait();
                },
                null
            );
        }
        var releaser = new Thread(() =>
        {
            Thread.Sleep(Starved);
            release.Set();
        })
        {
            IsBackground = true,
        };
        CaptureResult? result = null;
        var worker = new Thread(() => result = ProcessLauncher.Capture(WritesBothStreams(), TimeSpan.FromSeconds(60))) { IsBackground = true };
        try
        {
            occupied.Wait(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
            releaser.Start();
            worker.Start();
            worker.Join();
        }
        finally
        {
            release.Set();
            releaser.Join();
        }

        Assert.NotNull(result);
        Assert.True(result.Drained);
        Assert.Equal(0, result.Status);
        Assert.Equal("out", Text(result.Stdout));
        Assert.Equal("err", Text(result.Stderr));
    }

    private static ProcessStart ChildLeavingAGrandchild() =>
        OperatingSystem.IsWindows()
            ? new ProcessStart("cmd", ["/d", "/c", "echo", "done", "&", "start", "/b", "ping", "-n", "20", "127.0.0.1", ">nul"])
            : new ProcessStart("sh", ["-c", "echo done; sleep 20 &"]);

    [Fact]
    public void Capture_GrandchildKeepsAPipeOpen_ReturnsPromptlyWithTheOutputAndNotDrained()
    {
        var clock = Stopwatch.StartNew();

        var result = ProcessLauncher.Capture(ChildLeavingAGrandchild(), TimeSpan.FromSeconds(60));

        Assert.False(result.Drained);
        Assert.Equal("done", Text(result.Stdout));
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(10));
    }

    [Fact]
    public async Task Capture_GrandchildKeepsAPipeOpen_ReleasesTheReaderThreadsWithoutWaitingForIt()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "reads thread names from /proc");

        ProcessLauncher.Capture(ChildLeavingAGrandchild(), TimeSpan.FromSeconds(60));

        var clock = Stopwatch.StartNew();
        while (ReaderThreadAlive() && clock.Elapsed < TimeSpan.FromSeconds(5))
            await Task.Delay(50, TestContext.Current.CancellationToken);
        Assert.False(ReaderThreadAlive());
    }

    private static bool ReaderThreadAlive() =>
        Directory.EnumerateDirectories("/proc/self/task").Any(task => IsReader(Path.Combine(task, "comm")));

    private static bool IsReader(string comm)
    {
        try
        {
            return File.ReadAllText(comm).StartsWith("dg-capture-read", StringComparison.Ordinal);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }
}

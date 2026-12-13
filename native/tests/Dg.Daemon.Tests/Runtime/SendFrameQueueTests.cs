namespace Dg.Daemon.Tests.Runtime;

public sealed class SendFrameQueueTests : IDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(15);
    private readonly RuntimeProbe _probe = new();

    public void Dispose() => _probe.Dispose();

    private sealed class RecordingSocket : IDaemonSocket
    {
        private readonly TaskCompletionSource _gate = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly bool _blocked;
        private readonly List<string> _sent = [];

        public RecordingSocket(bool blocked = false) => _blocked = blocked;

        public IReadOnlyList<string> Sent
        {
            get
            {
                lock (_sent)
                    return [.. _sent];
            }
        }

        public void Unblock() => _gate.TrySetResult();

        public async ValueTask SendTextAsync(string text, CancellationToken ct)
        {
            if (_blocked)
                await _gate.Task.WaitAsync(ct);
            lock (_sent)
                _sent.Add(text);
        }

        public ValueTask SendBytesAsync(ReadOnlyMemory<byte> utf8, CancellationToken ct) =>
            SendTextAsync(System.Text.Encoding.UTF8.GetString(utf8.Span), ct);

        public ValueTask CloseAsync(int code, string reason, CancellationToken ct) => ValueTask.CompletedTask;

        public ValueTask<string?> ReceiveTextAsync(CancellationToken ct) => ValueTask.FromResult<string?>(null);
    }

    private static SendFrame Frame(long socketId, string text) => new(socketId, System.Text.Encoding.UTF8.GetBytes(text));

    private static ReduceResult EmitFrames(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message is Step
            ? new ReduceResult(
                state,
                [Frame(2, "x1"), Frame(1, "a"), Frame(2, "x2"), Frame(1, "b"), Frame(1, "c")]
            )
            : new ReduceResult(state, []);

    [Fact]
    public async Task SendFrame_TwoFramesToOneSocket_ArriveInEmissionOrderWhileAnotherSocketDoesNotRead()
    {
        var reader = new RecordingSocket();
        var stalled = new RecordingSocket(blocked: true);
        var sends = new SendFrameInterpreter();
        sends.Add(1, reader);
        sends.Add(2, stalled);
        var runtime = new DaemonRuntime(TestStates.Start(), EmitFrames, [sends], _probe.Time, _probe.Logger);
        var run = runtime.RunAsync(CancellationToken.None);

        runtime.Post(new Step("go"));
        await WaitUntilAsync(() => reader.Sent.Count == 3);
        stalled.Unblock();
        await WaitUntilAsync(() => stalled.Sent.Count == 2);
        runtime.Complete();
        await run.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(["a", "b", "c"], reader.Sent);
        Assert.Equal(["x1", "x2"], stalled.Sent);
    }

    private static async Task WaitUntilAsync(Func<bool> condition)
    {
        using var cts = new CancellationTokenSource(Limit);
        while (!condition())
            await Task.Delay(10, cts.Token);
    }
}

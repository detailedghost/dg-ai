using System.Runtime.InteropServices;
using System.Text;

namespace Dg.Daemon.Tests.Sockets;

public sealed class SendFrameBackpressureTests
{
    private sealed class ListPoster : IMessagePoster
    {
        private readonly Lock _gate = new();
        private readonly List<IDaemonMessage> _messages = [];

        public IReadOnlyList<IDaemonMessage> Messages
        {
            get
            {
                lock (_gate)
                    return [.. _messages];
            }
        }

        public void Post(IDaemonMessage message)
        {
            lock (_gate)
                _messages.Add(message);
        }
    }

    private static ReadOnlyMemory<byte> Bytes(string text) => Encoding.UTF8.GetBytes(text);

    private static async Task<List<string>> ReadAsync(InMemorySocket socket, int count)
    {
        var frames = new List<string>();
        for (var i = 0; i < count; i++)
            frames.Add(await socket.NextAsync(TimeSpan.FromSeconds(5)) ?? throw new TimeoutException($"frame {i} never arrived"));
        return frames;
    }

    [Fact]
    public async Task Broadcast_WhenOneSocketWithholdsItsDrain_TheOthersStillReceiveAndTheSlowOneKeepsOrder()
    {
        var interpreter = new SendFrameInterpreter();
        var slow = new InMemorySocket();
        var fast = new InMemorySocket();
        interpreter.Add(1, slow);
        interpreter.Add(2, fast);
        slow.Withhold();
        var poster = new ListPoster();

        foreach (var text in new[] { "f1", "f2", "f3" })
        {
            var payload = Bytes(text);
            interpreter.Run(new SendFrame(1, payload), poster);
            interpreter.Run(new SendFrame(2, payload), poster);
        }

        Assert.Equal(["f1", "f2", "f3"], await ReadAsync(fast, 3));
        Assert.Empty(slow.Sent);
        slow.Release();
        Assert.Equal(["f1", "f2", "f3"], await ReadAsync(slow, 3));
        Assert.Equal(["f1", "f2", "f3"], slow.Sent);
    }

    [Fact]
    public async Task SendFrame_WithoutACompletionKey_PostsNoMessage()
    {
        var interpreter = new SendFrameInterpreter();
        var socket = new InMemorySocket();
        interpreter.Add(1, socket);
        var poster = new ListPoster();

        interpreter.Run(new SendFrame(1, Bytes("a")), poster);
        await ReadAsync(socket, 1);
        await Task.Delay(50, TestContext.Current.CancellationToken);

        Assert.Empty(poster.Messages);
    }

    [Fact]
    public async Task SendFrame_WithACompletionKey_PostsOneCompletionAfterTheSendFinishes()
    {
        var interpreter = new SendFrameInterpreter();
        var socket = new InMemorySocket();
        interpreter.Add(1, socket);
        socket.Withhold();
        var poster = new ListPoster();

        interpreter.Run(new SendFrame(1, Bytes("a")) { CompletionKey = 41 }, poster);
        await Task.Delay(50, TestContext.Current.CancellationToken);
        Assert.Empty(poster.Messages);
        socket.Release();
        await ReadAsync(socket, 1);
        await Task.Delay(50, TestContext.Current.CancellationToken);

        Assert.Equal(41, Assert.Single(poster.Messages.OfType<SendCompleted>()).Key);
    }

    [Fact]
    public async Task SendFrame_WithACompletionKeyWhenTheSendFails_StillPostsOneCompletion()
    {
        var interpreter = new SendFrameInterpreter();
        var socket = new InMemorySocket { FailSends = true };
        interpreter.Add(1, socket);
        var poster = new ListPoster();

        interpreter.Run(new SendFrame(1, Bytes("a")) { CompletionKey = 7 }, poster);
        await Task.Delay(100, TestContext.Current.CancellationToken);

        Assert.Equal(7, Assert.Single(poster.Messages.OfType<SendCompleted>()).Key);
    }

    [Fact]
    public void SendFrame_WithACompletionKeyForASocketThatIsGone_PostsOneCompletionAtOnce()
    {
        var interpreter = new SendFrameInterpreter();
        var poster = new ListPoster();

        interpreter.Run(new SendFrame(99, Bytes("a")) { CompletionKey = 8 }, poster);

        Assert.Equal(8, Assert.Single(poster.Messages.OfType<SendCompleted>()).Key);
    }

    [Fact]
    public async Task SendFrame_SendsTheBytesOfThePayloadUnchanged()
    {
        var interpreter = new SendFrameInterpreter();
        var socket = new InMemorySocket();
        interpreter.Add(1, socket);
        var payload = Bytes("{\"text\":\"héllo €\"}");

        interpreter.Run(new SendFrame(1, payload), new ListPoster());

        Assert.Equal("{\"text\":\"héllo €\"}", (await ReadAsync(socket, 1))[0]);
    }

    [Fact]
    public void SendFrame_ExposesThePayloadAsSharedMemoryNotAString()
    {
        var payload = Bytes("x");
        var first = new SendFrame(1, payload);
        var second = new SendFrame(2, payload);

        Assert.True(MemoryMarshal.TryGetArray(first.Payload, out var a));
        Assert.True(MemoryMarshal.TryGetArray(second.Payload, out var b));
        Assert.Same(a.Array, b.Array);
    }
}

using System.Collections.Concurrent;
using System.Net.WebSockets;
using Dg.Daemon.Host;
using Dg.Daemon.Relay;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Relay;

public sealed class RelaySendFailedTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(15);

    private sealed class ThrowingSocket : IDaemonSocket
    {
        public ValueTask SendTextAsync(string text, CancellationToken ct) => throw new IOException("peer reset");

        public ValueTask SendBytesAsync(ReadOnlyMemory<byte> utf8, CancellationToken ct) => throw new IOException("peer reset");

        public ValueTask CloseAsync(int code, string reason, CancellationToken ct) => ValueTask.CompletedTask;

        public ValueTask<string?> ReceiveTextAsync(CancellationToken ct) => ValueTask.FromResult<string?>(null);
    }

    private sealed class Inbox : IMessagePoster
    {
        public ConcurrentQueue<IDaemonMessage> Posted { get; } = new();

        public void Post(IDaemonMessage message) => Posted.Enqueue(message);
    }

    private static async Task<IReadOnlyList<IDaemonMessage>> WaitForCompletionAsync(Inbox inbox, long key)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        timeout.CancelAfter(Limit);
        while (!inbox.Posted.Any(message => message is SendCompleted completed && completed.Key == key))
            await Task.Delay(10, timeout.Token);
        return [.. inbox.Posted.Where(message => message is SendFailed or SendCompleted)];
    }

    [Fact]
    public async Task KeyedSend_ThatThrows_PostsSendFailedBeforeSendCompleted()
    {
        var sends = new SendFrameInterpreter();
        sends.Add(7, new ThrowingSocket());
        var inbox = new Inbox();

        sends.Run(new SendFrame(7, "{}"u8.ToArray()) { CompletionKey = 41 }, inbox);

        Assert.Equal([new SendFailed(41), new SendCompleted(41)], await WaitForCompletionAsync(inbox, 41));
    }

    [Fact]
    public async Task KeyedSend_ToASocketWithNoLane_PostsSendFailedBeforeSendCompleted()
    {
        var sends = new SendFrameInterpreter();
        var inbox = new Inbox();

        sends.Run(new SendFrame(9, "{}"u8.ToArray()) { CompletionKey = 42 }, inbox);

        Assert.Equal([new SendFailed(42), new SendCompleted(42)], await WaitForCompletionAsync(inbox, 42));
    }

    [Fact]
    public async Task UnkeyedSend_ThatThrows_PostsNoSendFailed()
    {
        var sends = new SendFrameInterpreter();
        sends.Add(7, new ThrowingSocket());
        var inbox = new Inbox();

        sends.Run(new SendFrame(7, "{}"u8.ToArray()), inbox);
        sends.Run(new SendFrame(7, "{}"u8.ToArray()) { CompletionKey = 43 }, inbox);

        Assert.Equal([new SendFailed(43), new SendCompleted(43)], await WaitForCompletionAsync(inbox, 43));
    }

    [Fact]
    public async Task ExtensionClose_ExecutedBeforeAQueuedKeyedBrowserRequest_PostsNoSendFailedAndTheLaterSocketClosedSettlesTheRequestOnce()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        var request = rig.Rig.Effects.OfType<SendFrame>().Single(send => send.SocketId == extension && send.CompletionKey is not null);
        var key = Assert.NotNull(request.CompletionKey);
        using var closed = WebSocket.CreateFromStream(new MemoryStream(), new WebSocketCreationOptions { IsServer = true });
        var sends = new SendFrameInterpreter();
        sends.Add(extension, new WebSocketAdapter(closed));
        var inbox = new Inbox();

        sends.Run(new CloseSocket(extension, 1000, "bye"), inbox);
        sends.Run(request, inbox);
        var posted = await WaitForCompletionAsync(inbox, key);

        Assert.Equal([new SendCompleted(key)], posted);
        Assert.Equal(WebSocketState.CloseSent, closed.State);
        foreach (var message in posted)
            rig.Rig.Send(message);
        Assert.NotNull(rig.TimerKeyOf("pw-ext", "r-1"));
        Assert.Single(rig.State.Relay.Of(RelayFeatureId.PwExt).Pending);
        Assert.Empty(rig.Sent(cli, "cli-pw-ext-result"));

        rig.Close(extension);
        rig.Close(extension);

        var answer = Assert.Single(rig.Sent(cli, "cli-pw-ext-result"));
        Assert.False(answer.GetProperty("ok").GetBoolean());
        Assert.Equal(RelayTexts.PwExtExtensionGone, answer.GetProperty("error").GetString());
        Assert.Empty(rig.State.Relay.Of(RelayFeatureId.PwExt).Pending);
        Assert.Null(rig.TimerKeyOf("pw-ext", "r-1"));
    }
}

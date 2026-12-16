namespace Dg.Daemon.Tests.Runtime;

public sealed class CloseSocketLaneTests
{
    private sealed class ListPoster : IMessagePoster
    {
        public List<IDaemonMessage> Messages { get; } = [];

        public void Post(IDaemonMessage message)
        {
            lock (Messages)
                Messages.Add(message);
        }
    }

    [Fact]
    public async Task CloseSocket_QueuedAfterSends_ClosesOnlyAfterTheFramesLeaveInOrder()
    {
        var interpreter = new SendFrameInterpreter();
        var socket = new InMemorySocket();
        interpreter.Add(1, socket);
        socket.Withhold();
        var poster = new ListPoster();

        interpreter.Run(new SendFrame(1, "e1"u8.ToArray()), poster);
        interpreter.Run(new CloseSocket(1, 1008, "invalid frame budget exceeded"), poster);
        await Task.Delay(50, TestContext.Current.CancellationToken);
        Assert.Null(socket.Closed);
        socket.Release();
        await socket.NextAsync(TimeSpan.FromSeconds(5));
        for (var i = 0; i < 100 && socket.Closed is null; i++)
            await Task.Delay(20, TestContext.Current.CancellationToken);

        Assert.Equal(["e1"], socket.Sent);
        Assert.Equal((1008, "invalid frame budget exceeded"), socket.Closed);
    }

    [Fact]
    public void CloseSocket_ForASocketThatIsGone_IsADrop()
    {
        var interpreter = new SendFrameInterpreter();

        var result = interpreter.Run(new CloseSocket(99, 1011, "internal error"), new ListPoster());

        Assert.Null(result);
        Assert.True(interpreter.Handles(new CloseSocket(1, 1000, "")));
    }
}

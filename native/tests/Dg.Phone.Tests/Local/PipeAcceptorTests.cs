using System.IO.Pipes;
using Dg.Phone.Local;

namespace Dg.Phone.Tests.Local;

public sealed class PipeAcceptorTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string NewName() => $"dgp-{Guid.NewGuid():N}"[..16];

    private static NamedPipeServerStream Create(string name) =>
        new(name, PipeDirection.InOut, NamedPipeServerStream.MaxAllowedServerInstances, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);

    [Fact]
    public async Task AcceptAsync_DisposedWhileTheNextPipeIsMade_ClosesTheNextPipe()
    {
        var name = NewName();
        PipeAcceptor? acceptor = null;
        List<NamedPipeServerStream> made = [];
        acceptor = new PipeAcceptor(first =>
        {
            if (!first)
                acceptor!.DisposeAsync().AsTask().GetAwaiter().GetResult();
            var pipe = Create(name);
            made.Add(pipe);
            return pipe;
        });
        await using var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);
        var accept = acceptor.AcceptAsync(Ct).AsTask();
        await client.ConnectAsync(Ct);

        await using var served = await accept;

        Assert.Equal(2, made.Count);
        Assert.Same(made[0], served);
        await Assert.ThrowsAsync<ObjectDisposedException>(() => made[1].WaitForConnectionAsync(Ct).WaitAsync(TimeSpan.FromSeconds(5), Ct));
        await Assert.ThrowsAsync<ObjectDisposedException>(() => acceptor.AcceptAsync(Ct).AsTask());
    }

    [Fact]
    public async Task AcceptAsync_NextPipeCannotBeMade_KeepsTheAcceptedPipeAndRetriesOnTheNextCall()
    {
        var name = NewName();
        var calls = 0;
        await using var acceptor = new PipeAcceptor(_ => Interlocked.Increment(ref calls) == 2 ? throw new IOException("busy") : Create(name));
        await using var one = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);
        var first = acceptor.AcceptAsync(Ct).AsTask();
        await one.ConnectAsync(Ct);
        await using var served = await first;
        var second = acceptor.AcceptAsync(Ct).AsTask();
        await using var two = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);
        await two.ConnectAsync(Ct);

        await using var again = await second;

        Assert.True(calls >= 3);
        Assert.NotSame(served, again);
    }
}

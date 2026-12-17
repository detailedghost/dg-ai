using System.Text;
using Dg.Core.Process;

namespace Dg.Core.Tests.Process;

public sealed class CaptureBufferWipeTests
{
    private static readonly byte[] Payload = Encoding.UTF8.GetBytes("wipe-marker-0123456789-abcdefghijklmnopqrstuvwxyz");

    [Fact]
    public void Dispose_AfterTheStreamEnds_ZeroesTheCapturedBytesAndTheReadChunk()
    {
        var buffer = new ProcessLauncher.CaptureBuffer(new MemoryStream([.. Payload]), 4096, null);
        Assert.True(buffer.Drain(TimeSpan.FromSeconds(10)));
        Assert.Equal(Payload, buffer.Snapshot());
        var backing = buffer.Backing;
        var chunk = buffer.Chunk;
        Assert.Contains(backing, value => value != 0);

        buffer.Dispose();

        Assert.All(backing, value => Assert.Equal(0, value));
        Assert.All(chunk, value => Assert.Equal(0, value));
        Assert.Empty(buffer.Snapshot());
    }

    [Fact]
    public void Pump_BetweenReads_LeavesNoCapturedBytesInTheChunk()
    {
        var buffer = new ProcessLauncher.CaptureBuffer(new MemoryStream([.. Payload]), 4096, null);

        Assert.True(buffer.Drain(TimeSpan.FromSeconds(10)));

        Assert.All(buffer.Chunk, value => Assert.Equal(0, value));
        buffer.Dispose();
    }

    [Fact]
    public void Dispose_StreamThatPassesTheCap_ZeroesTheBytesItKept()
    {
        var big = new byte[3000];
        Array.Fill(big, (byte)0x5A);
        var buffer = new ProcessLauncher.CaptureBuffer(new MemoryStream(big), 2500, null);
        Assert.True(buffer.Drain(TimeSpan.FromSeconds(10)));
        Assert.Equal(2500, buffer.Snapshot().Length);
        var backing = buffer.Backing;

        buffer.Dispose();

        Assert.All(backing, value => Assert.Equal(0, value));
    }

    [Fact]
    public void Dispose_ReaderStillBlockedInRead_KeepsTheLateBytesOutOfTheBufferAndClearsTheChunk()
    {
        using var release = new ManualResetEventSlim();
        var buffer = new ProcessLauncher.CaptureBuffer(new GatedStream(release, Payload), 4096, null);
        var chunk = buffer.Chunk;

        buffer.Dispose();
        release.Set();
        Assert.False(buffer.Drain(TimeSpan.FromSeconds(10)));

        Assert.Empty(buffer.Snapshot());
        Assert.All(buffer.Backing, value => Assert.Equal(0, value));
        Assert.All(chunk, value => Assert.Equal(0, value));
    }

    private sealed class GatedStream(ManualResetEventSlim release, byte[] payload) : Stream
    {
        private bool _delivered;

        public override bool CanRead => true;

        public override bool CanSeek => false;

        public override bool CanWrite => false;

        public override long Length => throw new NotSupportedException();

        public override long Position
        {
            get => throw new NotSupportedException();
            set => throw new NotSupportedException();
        }

        public override int Read(Span<byte> buffer)
        {
            release.Wait();
            if (_delivered)
                return 0;
            _delivered = true;
            payload.CopyTo(buffer);
            return payload.Length;
        }

        public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));

        public override void Flush() { }

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}

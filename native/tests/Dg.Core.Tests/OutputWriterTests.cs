using System.Text;
using Dg.Core.Output;

namespace Dg.Core.Tests;

public sealed class OutputWriterTests
{
    [Fact]
    public void WriteLine_MultibyteText_WritesUtf8WithLfAndNoBom()
    {
        using var stream = new MemoryStream();
        var writer = new OutputWriter(stream);

        writer.WriteLine("café ✓");
        writer.Flush();

        Assert.Equal("café ✓\n"u8.ToArray(), stream.ToArray());
    }

    [Fact]
    public void Write_TextLargerThanStackBuffer_RoundTrips()
    {
        using var stream = new MemoryStream();
        var writer = new OutputWriter(stream);
        var text = new string('é', 5000);

        writer.Write(text);
        writer.Flush();

        Assert.Equal(text, Encoding.UTF8.GetString(stream.ToArray()));
    }

    [Fact]
    public void WriteLine_NoArguments_WritesNewlineOnly()
    {
        using var stream = new MemoryStream();
        var writer = new OutputWriter(stream);

        writer.WriteLine();
        writer.Flush();

        Assert.Equal("\n"u8.ToArray(), stream.ToArray());
    }

    [Fact]
    public void WriteLine_Text_WritesTextAndNewlineInOneCall()
    {
        var stream = new CountingStream();
        var writer = new OutputWriter(stream);

        writer.WriteLine("hook output");

        Assert.Equal(1, stream.Writes);
        Assert.Equal("hook output\n", Encoding.UTF8.GetString(stream.Bytes.ToArray()));
    }

    [Fact]
    public void OpenStrict_PipeWhoseReaderClosed_ThrowsOnWrite()
    {
        using var reader = new System.IO.Pipes.AnonymousPipeServerStream(System.IO.Pipes.PipeDirection.In, HandleInheritability.None);
        using var writerHandle = new System.IO.Pipes.AnonymousPipeClientStream(System.IO.Pipes.PipeDirection.Out, reader.ClientSafePipeHandle);
        reader.Dispose();
        var stream = OutputWriter.OpenStrict(
            new Microsoft.Win32.SafeHandles.SafeFileHandle(writerHandle.SafePipeHandle.DangerousGetHandle(), false),
            () => throw new InvalidOperationException("fallback used")
        );

        Assert.ThrowsAny<IOException>(() =>
        {
            stream.Write("hello"u8);
            stream.Flush();
        });
    }

    [Theory]
    [InlineData(109)]
    [InlineData(232)]
    [InlineData(233)]
    public void WindowsPipe_ReaderClosed_ThrowsOnWrite(int error)
    {
        var stream = new WindowsPipeStream(
            (ReadOnlySpan<byte> _, out int code) =>
            {
                code = error;
                return 0;
            }
        );

        Assert.Throws<IOException>(() => new OutputWriter(stream).Write("hello"));
    }

    [Fact]
    public void WindowsPipe_ShortWrites_WritesEveryByteInOrder()
    {
        List<byte> seen = [];
        var stream = new WindowsPipeStream(
            (ReadOnlySpan<byte> bytes, out int code) =>
            {
                code = 0;
                var count = Math.Min(3, bytes.Length);
                seen.AddRange(bytes[..count]);
                return count;
            }
        );

        new OutputWriter(stream).WriteLine("hello pipe");

        Assert.Equal("hello pipe\n"u8.ToArray(), seen);
    }

    [Fact]
    public void OpenStrict_RegularFile_UsesTheFallback()
    {
        var path = Path.GetTempFileName();
        try
        {
            using var file = File.OpenHandle(path, FileMode.Open, FileAccess.Write);
            using var fallback = new MemoryStream();

            Assert.Same(fallback, OutputWriter.OpenStrict(file, () => fallback));
        }
        finally
        {
            File.Delete(path);
        }
    }

    private sealed class CountingStream : MemoryStream
    {
        public int Writes { get; private set; }

        public ReadOnlySpan<byte> Bytes => GetBuffer().AsSpan(0, (int)Length);

        public override void Write(ReadOnlySpan<byte> buffer)
        {
            Writes++;
            base.Write(buffer);
        }

        public override void WriteByte(byte value)
        {
            Writes++;
            base.WriteByte(value);
        }
    }
}

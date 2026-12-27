using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Dg.Core.Output;

/// <summary>A pipe that reports a closed reader. The console stream of .NET counts such a write as done.</summary>
internal sealed partial class WindowsPipeStream(WindowsPipeStream.PipeWrite write) : Stream
{
    private const int FileTypePipe = 3;

    internal delegate int PipeWrite(ReadOnlySpan<byte> bytes, out int error);

    public static WindowsPipeStream? TryOpen(SafeFileHandle handle) =>
        GetFileType(handle) == FileTypePipe
            ? new WindowsPipeStream(
                (ReadOnlySpan<byte> bytes, out int error) =>
                {
                    var done = WriteFile(handle, bytes, bytes.Length, out var written, 0) != 0;
                    error = done ? 0 : Marshal.GetLastPInvokeError();
                    return written;
                }
            )
            : null;

    public static WindowsPipeStream? TryOpenStdout() => TryOpen(new SafeFileHandle(GetStdHandle(StandardOutput), false));

    public override bool CanRead => false;

    public override bool CanSeek => false;

    public override bool CanWrite => true;

    public override long Length => throw new NotSupportedException();

    public override long Position
    {
        get => throw new NotSupportedException();
        set => throw new NotSupportedException();
    }

    public override void Write(ReadOnlySpan<byte> buffer)
    {
        while (!buffer.IsEmpty)
        {
            var written = write(buffer, out var error);
            if (error != 0 || written <= 0)
                throw new IOException($"cannot write to the pipe (error {error})");
            buffer = buffer[written..];
        }
    }

    public override void Write(byte[] buffer, int offset, int count) => Write(buffer.AsSpan(offset, count));

    public override void Flush() { }

    public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

    public override void SetLength(long value) => throw new NotSupportedException();

    private const int StandardOutput = -11;

    [LibraryImport("kernel32.dll")]
    private static partial nint GetStdHandle(int id);

    [LibraryImport("kernel32.dll")]
    private static partial int GetFileType(SafeFileHandle handle);

    [LibraryImport("kernel32.dll", SetLastError = true)]
    private static partial int WriteFile(SafeFileHandle handle, ReadOnlySpan<byte> bytes, int count, out int written, nint overlapped);
}

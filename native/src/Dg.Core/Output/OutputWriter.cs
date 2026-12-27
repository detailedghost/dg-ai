using System.Buffers;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Dg.Core.Output;

public sealed class OutputWriter(Stream stream)
{
    private const int StackLimit = 512;

    public static OutputWriter Out { get; } = new(Console.OpenStandardOutput());

    private static readonly Lazy<OutputWriter> s_strictOut = new(static () => new OutputWriter(OpenStrictStdout()));

    /// <summary>For stdout, a writer that throws when the reader of the pipe is gone. Any other writer is returned as it is.</summary>
    public OutputWriter Strict => ReferenceEquals(this, Out) ? s_strictOut.Value : this;

    public static OutputWriter Err { get; } = new(Console.OpenStandardError());

    public static Stream OpenStrict(SafeFileHandle handle, Func<Stream> fallback)
    {
        if (OperatingSystem.IsWindows())
            return WindowsPipeStream.TryOpen(handle) ?? fallback();
        try
        {
            var stream = new FileStream(handle, FileAccess.Write, 1, false);
            if (!stream.CanSeek)
                return stream;
        }
        catch (Exception e) when (e is IOException or ArgumentException or UnauthorizedAccessException or NotSupportedException) { }
        return fallback();
    }

    public void Write(ReadOnlySpan<char> text) => Emit(text, newline: false);

    public void WriteLine(ReadOnlySpan<char> text) => Emit(text, newline: true);

    public void WriteLine() => stream.WriteByte((byte)'\n');

    private static Stream OpenStrictStdout() =>
        OperatingSystem.IsWindows()
            ? WindowsPipeStream.TryOpenStdout() ?? Console.OpenStandardOutput()
            : OpenStrict(new SafeFileHandle(1, false), Console.OpenStandardOutput);

    private void Emit(ReadOnlySpan<char> text, bool newline)
    {
        var max = Encoding.UTF8.GetMaxByteCount(text.Length) + 1;
        byte[]? rented = null;
        Span<byte> buffer = max <= StackLimit ? stackalloc byte[StackLimit] : rented = ArrayPool<byte>.Shared.Rent(max);
        try
        {
            var length = Encoding.UTF8.GetBytes(text, buffer);
            if (newline)
                buffer[length++] = (byte)'\n';
            stream.Write(buffer[..length]);
        }
        finally
        {
            if (rented is not null)
                ArrayPool<byte>.Shared.Return(rented);
        }
    }

    public void Flush() => stream.Flush();
}

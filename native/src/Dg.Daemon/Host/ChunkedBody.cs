using System.Buffers;

namespace Dg.Daemon.Host;

/// <summary>Decodes a Transfer-Encoding: chunked request body and holds the route cap on the decoded bytes.</summary>
internal sealed class ChunkedBody(Stream stream, byte[] buffered, TimeSpan readDeadline) : IRequestBody
{
    private const int Unread = 0;
    private const int Reading = 1;
    private const int Finished = 2;
    private const int Over = 3;
    private const int Broken = 4;
    private const int WindowBytes = 8 * 1024;
    private const int InitialBodyBytes = 64 * 1024;

    public const int MaxLineBytes = 4 * 1024;

    public const int MaxTrailerBytes = 16 * 1024;

    public static DaemonResponse Refusal { get; } = DaemonResponse.Text(400, "malformed chunked body");

    private int _state;

    public bool Malformed => Volatile.Read(ref _state) == Broken;

    public bool Complete => Volatile.Read(ref _state) == Finished;

    public async ValueTask<BodyRead> ReadAsync(long cap, int headroom, CancellationToken ct)
    {
        if (Interlocked.CompareExchange(ref _state, Reading, Unread) != Unread)
            throw new InvalidOperationException("the request body was read already");
        var limit = Math.Min(cap, Array.MaxLength - headroom);
        var window = ArrayPool<byte>.Shared.Rent(Math.Max(WindowBytes, buffered.Length));
        buffered.CopyTo(window, 0);
        var reader = new ChunkReader(stream, window, buffered.Length);
        try
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
            deadline.CancelAfter(readDeadline);
            var body = new byte[headroom + Math.Min(limit, InitialBodyBytes)];
            var filled = headroom;
            while (true)
            {
                var size = await reader.ReadSizeAsync(deadline.Token).ConfigureAwait(false);
                if (size == 0)
                {
                    await reader.SkipTrailersAsync(deadline.Token).ConfigureAwait(false);
                    Volatile.Write(ref _state, Finished);
                    return new BodyRead(body.AsMemory(0, filled), false);
                }
                if (size > limit - (filled - headroom))
                {
                    Volatile.Write(ref _state, Over);
                    return BodyRead.Over;
                }
                var end = filled + (int)size;
                if (end > body.Length)
                    Array.Resize(ref body, (int)Math.Min(headroom + limit, Math.Max(end, body.Length * 2L)));
                await reader.ReadExactlyAsync(body.AsMemory(filled, (int)size), deadline.Token).ConfigureAwait(false);
                filled = end;
                await reader.ExpectLineEndAsync(deadline.Token).ConfigureAwait(false);
            }
        }
        catch (Exception ex) when (ex is MalformedChunkException or EndOfStreamException)
        {
            Volatile.Write(ref _state, Broken);
            throw;
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(window);
        }
    }

    private sealed class MalformedChunkException() : IOException("malformed chunked body");

    private sealed class ChunkReader(Stream stream, byte[] window, int end)
    {
        private int _start;
        private int _end = end;

        public async ValueTask<long> ReadSizeAsync(CancellationToken ct)
        {
            var lineEnd = await LineAsync(ct).ConfigureAwait(false);
            var size = ParseSize(window.AsSpan(_start, lineEnd - _start));
            _start = lineEnd + 2;
            return size;
        }

        public async ValueTask SkipTrailersAsync(CancellationToken ct)
        {
            var total = 0;
            while (true)
            {
                var lineEnd = await LineAsync(ct).ConfigureAwait(false);
                var length = lineEnd - _start;
                _start = lineEnd + 2;
                if (length == 0)
                    return;
                total += length + 2;
                if (total > MaxTrailerBytes)
                    throw new MalformedChunkException();
            }
        }

        public async ValueTask ReadExactlyAsync(Memory<byte> target, CancellationToken ct)
        {
            var take = Math.Min(_end - _start, target.Length);
            window.AsSpan(_start, take).CopyTo(target.Span);
            _start += take;
            if (take < target.Length)
                await stream.ReadExactlyAsync(target[take..], ct).ConfigureAwait(false);
        }

        public async ValueTask ExpectLineEndAsync(CancellationToken ct)
        {
            while (_end - _start < 2)
                await FillAsync(ct).ConfigureAwait(false);
            if (window[_start] != '\r' || window[_start + 1] != '\n')
                throw new MalformedChunkException();
            _start += 2;
        }

        private async ValueTask<int> LineAsync(CancellationToken ct)
        {
            var scanned = 0;
            while (true)
            {
                var found = window.AsSpan(_start + scanned, _end - _start - scanned).IndexOf((byte)'\n');
                if (found >= 0)
                {
                    var newline = _start + scanned + found;
                    if (newline == _start || window[newline - 1] != '\r' || newline - _start > MaxLineBytes)
                        throw new MalformedChunkException();
                    return newline - 1;
                }
                scanned = _end - _start;
                if (scanned > MaxLineBytes)
                    throw new MalformedChunkException();
                await FillAsync(ct).ConfigureAwait(false);
            }
        }

        private async ValueTask FillAsync(CancellationToken ct)
        {
            if (_start > 0)
            {
                window.AsSpan(_start, _end - _start).CopyTo(window);
                _end -= _start;
                _start = 0;
            }
            var read = await stream.ReadAsync(window.AsMemory(_end), ct).ConfigureAwait(false);
            if (read == 0)
                throw new EndOfStreamException();
            _end += read;
        }

        private static long ParseSize(ReadOnlySpan<byte> line)
        {
            var extension = line.IndexOf((byte)';');
            var digits = extension < 0 ? line : line[..extension].TrimEnd(" \t"u8);
            if (digits.IsEmpty)
                throw new MalformedChunkException();
            long size = 0;
            foreach (var digit in digits)
            {
                var value = HexValue(digit);
                if (value < 0 || size > long.MaxValue >> 4)
                    throw new MalformedChunkException();
                size = (size << 4) | (long)value;
            }
            return size;
        }

        private static int HexValue(byte digit) =>
            digit switch
            {
                >= (byte)'0' and <= (byte)'9' => digit - '0',
                >= (byte)'a' and <= (byte)'f' => digit - 'a' + 10,
                >= (byte)'A' and <= (byte)'F' => digit - 'A' + 10,
                _ => -1,
            };
    }
}

using System.Text;
using Dg.Core.Plugins.Runtime;

namespace Dg.Core.Files;

/// <summary>Where a follow starts: the byte offset after the last whole line and the inode it was read from.</summary>
public readonly record struct LogPosition(long Size, long Inode)
{
    public static LogPosition Missing { get; } = new(0, -1);
}

public sealed record LogTailRead(IReadOnlyList<string> Lines, LogPosition Position);

/// <summary>Port of readTail and follow of common/node/log-tail.ts.</summary>
public static class LogTail
{
    private const int BlockBytes = 64 * 1024;
    private const int FollowReadBytes = 1024 * 1024;

    /// <summary>The last whole lines; a half-written last line is left out and Size ends after the last newline.</summary>
    public static LogTailRead Read(string path, long count)
    {
        ArgumentNullException.ThrowIfNull(path);
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        var inode = (long)FileIdentity.Of(stream.SafeFileHandle);
        var blocks = new List<byte[]>();
        long end = -1;
        long newlines = 0;
        var from = stream.Length;
        while (from > 0 && newlines <= count)
        {
            var start = Math.Max(0, from - BlockBytes);
            var block = ReadRange(stream, start, from);
            blocks.Insert(0, block);
            from = start;
            if (end == -1)
            {
                var last = Array.LastIndexOf(block, (byte)'\n');
                if (last == -1)
                    continue;
                end = start + last + 1;
                newlines += CountNewlines(block, last + 1);
            }
            else
            {
                newlines += CountNewlines(block, block.Length);
            }
        }
        if (end == -1)
            return new LogTailRead([], new LogPosition(0, inode));
        var joined = new byte[end - from];
        var at = 0;
        foreach (var block in blocks)
        {
            var take = (int)Math.Min(block.Length, joined.Length - at);
            if (take <= 0)
                break;
            block.AsSpan(0, take).CopyTo(joined.AsSpan(at));
            at += take;
        }
        var lines = new List<string>(Encoding.UTF8.GetString(joined).Split('\n'));
        lines.RemoveAt(lines.Count - 1);
        var keep = count > 0 ? lines.GetRange((int)Math.Max(0, lines.Count - count), (int)Math.Min(lines.Count, count)) : [];
        return new LogTailRead(keep, new LogPosition(end, inode));
    }

    /// <summary>Prints each new whole line until <paramref name="ct"/> cancels; starts again at byte 0 after a rotation or a cut.</summary>
    public static async Task FollowAsync(
        string path,
        LogPosition start,
        Action<IReadOnlyList<string>> output,
        TimeSpan poll,
        Func<TimeSpan, CancellationToken, Task> delay,
        CancellationToken ct
    )
    {
        ArgumentNullException.ThrowIfNull(path);
        ArgumentNullException.ThrowIfNull(output);
        ArgumentNullException.ThrowIfNull(delay);
        var state = new FollowState(start.Size, start.Inode);
        var backlog = false;
        while (!ct.IsCancellationRequested)
        {
            if (!backlog)
            {
                try
                {
                    await delay(poll, ct).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    return;
                }
            }
            if (ct.IsCancellationRequested)
                return;
            var chunk = ReadNew(path, state);
            backlog = chunk?.Length == FollowReadBytes;
            if (chunk is not { Length: > 0 })
                continue;
            state.Offset += chunk.Length;
            var chars = new char[state.Decoder.GetCharCount(chunk, flush: false)];
            state.Decoder.GetChars(chunk, chars, flush: false);
            var parts = (state.Pending + new string(chars)).Split('\n');
            state.Pending = parts[^1];
            if (parts.Length > 1)
                output(parts[..^1]);
        }
    }

    private sealed class FollowState(long offset, long inode)
    {
        public long Offset { get; set; } = offset;

        public long Inode { get; set; } = inode;

        public string Pending { get; set; } = "";

        public Decoder Decoder { get; } = new UTF8Encoding(false).GetDecoder();
    }

    private static byte[]? ReadNew(string path, FollowState state)
    {
        FileStream stream;
        try
        {
            stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException or UnauthorizedAccessException or IOException)
        {
            return null;
        }
        using (stream)
        {
            var inode = (long)FileIdentity.Of(stream.SafeFileHandle);
            var size = stream.Length;
            if (inode != state.Inode || size < state.Offset)
            {
                state.Offset = 0;
                state.Pending = "";
                state.Decoder.Reset();
                state.Inode = inode;
            }
            return ReadRange(stream, state.Offset, Math.Min(size, state.Offset + FollowReadBytes));
        }
    }

    private static byte[] ReadRange(FileStream stream, long from, long to)
    {
        var buffer = new byte[Math.Max(0, to - from)];
        stream.Position = from;
        var read = 0;
        while (read < buffer.Length)
        {
            var got = stream.Read(buffer, read, buffer.Length - read);
            if (got == 0)
                break;
            read += got;
        }
        return read == buffer.Length ? buffer : buffer[..read];
    }

    private static long CountNewlines(byte[] block, int limit)
    {
        long count = 0;
        foreach (var b in block.AsSpan(0, limit))
        {
            if (b == '\n')
                count++;
        }
        return count;
    }
}

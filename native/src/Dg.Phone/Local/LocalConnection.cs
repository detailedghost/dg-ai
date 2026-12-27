using System.Buffers;
using System.IO.Pipelines;
using Dg.Core.Plugins.Contract;
using Dg.Core.Transport.Framing;

namespace Dg.Phone.Local;

internal sealed class LocalConnection : IAsyncDisposable
{
    private readonly Stream _stream;
    private readonly PipeReader _reader;
    private readonly byte[] _head = new byte[PluginProtocol.HeaderBytes];
    private readonly SemaphoreSlim _write = new(1, 1);
    private bool _torn;

    public LocalConnection(Stream stream)
    {
        _stream = stream;
        _reader = PipeReader.Create(stream);
    }

    public async ValueTask<LocalFrame?> ReadAsync(CancellationToken ct)
    {
        while (true)
        {
            var result = await _reader.ReadAsync(ct).ConfigureAwait(false);
            var buffer = result.Buffer;
            if (buffer.Length >= PluginProtocol.HeaderBytes)
            {
                buffer.Slice(0, PluginProtocol.HeaderBytes).CopyTo(_head);
                var header = FrameHeader.Parse(_head);
                if (header.Length > LocalProtocol.MaxFrameBytes)
                    throw new LocalFrameException("frame is over the limit");
                if (FrameReader.TryRead(ref buffer, out var frame))
                {
                    var payload = frame.Payload.ToArray();
                    _reader.AdvanceTo(buffer.Start);
                    return new LocalFrame(frame.Header, payload);
                }
            }
            if (result.IsCompleted)
                return null;
            _reader.AdvanceTo(buffer.Start, buffer.End);
        }
    }

    public async ValueTask WriteAsync(FrameFlags flags, uint requestId, byte[] payload, CancellationToken ct)
    {
        if (payload.Length > LocalProtocol.MaxFrameBytes)
            throw new LocalFrameException("frame is over the limit");
        using var frame = FrameWriter.Encode(FrameEncoding.Json, flags, requestId, payload);
        await _write.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            if (_torn)
                throw new LocalFrameException("an earlier frame was cut off");
            _torn = true;
            await _stream.WriteAsync(frame.Memory, ct).ConfigureAwait(false);
            _torn = false;
        }
        finally
        {
            _write.Release();
        }
    }

    public async ValueTask DisposeAsync()
    {
        await _reader.CompleteAsync().ConfigureAwait(false);
        await _stream.DisposeAsync().ConfigureAwait(false);
    }
}

internal readonly record struct LocalFrame(FrameHeader Header, byte[] Payload)
{
    public bool IsJson(FrameFlags flags) => Header.Encoding == FrameEncoding.Json && Header.Flags == flags;
}

internal sealed class LocalFrameException(string message) : Exception(message);

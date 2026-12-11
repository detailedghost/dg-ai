namespace Dg.Daemon.Host;

public readonly record struct BodyRead(ReadOnlyMemory<byte> Bytes, bool TooLarge)
{
    public static BodyRead Empty { get; } = new(ReadOnlyMemory<byte>.Empty, false);

    public static BodyRead Over { get; } = new(ReadOnlyMemory<byte>.Empty, true);
}

public interface IRequestBody
{
    ValueTask<BodyRead> ReadAsync(long cap, CancellationToken ct);
}

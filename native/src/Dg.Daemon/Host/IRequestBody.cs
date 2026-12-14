namespace Dg.Daemon.Host;

public readonly record struct BodyRead(ReadOnlyMemory<byte> Bytes, bool TooLarge)
{
    public static BodyRead Empty { get; } = new(ReadOnlyMemory<byte>.Empty, false);

    public static BodyRead Over { get; } = new(ReadOnlyMemory<byte>.Empty, true);
}

public interface IRequestBody
{
    /// <summary>Reads the body into one array after <paramref name="headroom"/> zero bytes; a headroom above 0 sizes the array exactly when the length is declared.</summary>
    ValueTask<BodyRead> ReadAsync(long cap, int headroom, CancellationToken ct);
}

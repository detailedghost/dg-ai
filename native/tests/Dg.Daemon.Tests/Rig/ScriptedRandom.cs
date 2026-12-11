using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.Rig;

internal sealed class ScriptedRandom : IRandomSource
{
    private readonly Queue<byte[]>? _blocks;
    private readonly Queue<string>? _uuids;
    private int _counter;

    private ScriptedRandom(Queue<byte[]>? blocks, Queue<string>? uuids)
    {
        _blocks = blocks;
        _uuids = uuids;
    }

    public List<int> FillSizes { get; } = [];

    public static ScriptedRandom Counting() => new(null, null);

    public static ScriptedRandom Replay(IEnumerable<byte[]> blocks, IEnumerable<string> uuids) =>
        new(new Queue<byte[]>(blocks), new Queue<string>(uuids));

    public void Fill(Span<byte> destination)
    {
        FillSizes.Add(destination.Length);
        if (_blocks is not null)
        {
            if (!_blocks.TryDequeue(out var next))
                throw new InvalidOperationException("the scripted random source ran out of blocks");
            if (next.Length != destination.Length)
                throw new InvalidOperationException($"a draw of {destination.Length} bytes met a scripted block of {next.Length}");
            next.CopyTo(destination);
            return;
        }
        var count = Interlocked.Increment(ref _counter);
        for (var i = 0; i < destination.Length; i++)
            destination[i] = (byte)((count * 31) + i);
    }

    public string NewUuid()
    {
        if (_uuids is not null)
            return _uuids.TryDequeue(out var next) ? next : throw new InvalidOperationException("the scripted random source ran out of uuids");
        var count = Interlocked.Increment(ref _counter);
        return new Guid(count, 0, 0, [0, 0, 0, 0, 0, 0, 0, 1]).ToString("D");
    }
}

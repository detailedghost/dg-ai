using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Relay;

internal sealed class LoopRig : IAsyncDisposable
{
    private readonly PhoneDbHarness _harness = new();

    public LoopRig(
        IRelayPool pool,
        ManualTime time,
        IReadOnlyList<string> relays,
        IReadOnlyList<KeyEntry>? keys = null,
        LivenessOptions? liveness = null,
        KeyEntry? me = null,
        long cursor = 0
    )
    {
        Me = me ?? TestKeys.New(PhoneStore.DefaultNumberKeyId);
        Time = time;
        Db = _harness.Open();
        if (cursor > 0)
            PhoneStore.WriteCursor(Db, cursor);
        Loop = new RelayLoop(
            new RelayLoopOptions
            {
                Pool = pool,
                Pipeline = Pipeline,
                Db = Db,
                Time = time,
                Keys = keys ?? [Me],
                Relays = relays,
                Liveness = liveness ?? new LivenessOptions { Random = () => 0 },
                Log = Logs.Add,
            }
        );
    }

    public KeyEntry Me { get; }

    public ManualTime Time { get; }

    public PhoneDb Db { get; }

    public RecordingPipeline Pipeline { get; } = new();

    public List<string> Logs { get; } = [];

    public RelayLoop Loop { get; }

    public long Cursor => PhoneStore.ReadCursor(Db);

    public async ValueTask DisposeAsync()
    {
        await Loop.DisposeAsync();
        Db.Dispose();
        _harness.Dispose();
    }
}

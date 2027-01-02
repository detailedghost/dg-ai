using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Relay;

internal sealed class RecordingPipeline : IInboxPipeline
{
    private readonly Lock _gate = new();
    private int _active;

    public List<IReadOnlyList<OpenedWrap>> Batches { get; } = [];

    public List<long> StartedAt { get; } = [];

    public List<NostrEvent> Live { get; } = [];

    public int Begun { get; private set; }

    public int MaxConcurrent { get; private set; }

    public Func<NostrEvent, LiveVerdict>? Verdict { get; set; }

    public Func<IReadOnlyList<OpenedWrap>, IReadOnlyList<string>>? Remember { get; set; }

    public Func<IReadOnlyList<OpenedWrap>, bool>? Adds { get; set; }

    public Action? Work { get; set; }

    public Func<Exception?>? BeginFault { get; set; }

    public ICatchUpSession BeginCatchUp()
    {
        if (BeginFault?.Invoke() is { } fault)
            throw fault;
        lock (_gate)
            Begun++;
        return new Session(this);
    }

    public LiveVerdict AdmitLive(NostrEvent wrap, IReadOnlyList<KeyEntry> keys, long now)
    {
        lock (_gate)
        {
            _active++;
            MaxConcurrent = Math.Max(MaxConcurrent, _active);
        }
        try
        {
            Work?.Invoke();
            lock (_gate)
                Live.Add(wrap);
            return Verdict?.Invoke(wrap) ?? Default(wrap, keys);
        }
        finally
        {
            lock (_gate)
                _active--;
        }
    }

    public bool Keeps(NostrEvent wrap, IReadOnlyList<KeyEntry> keys) => true;

    private static LiveVerdict Default(NostrEvent wrap, IReadOnlyList<KeyEntry> keys)
    {
        var opened = Nip59.Unwrap(wrap, keys);
        return opened.Rejection == UnwrapRejection.None && SelfProbe.Matches(opened.Rumor!, keys)
            ? LiveVerdict.Known
            : LiveVerdict.Admitted;
    }

    private sealed class Session(RecordingPipeline owner) : ICatchUpSession
    {
        public CaughtUp Apply(
            IReadOnlyList<OpenedWrap> batch,
            IReadOnlyList<KeyEntry> keys,
            long startedAt
        )
        {
            lock (owner._gate)
            {
                owner.Batches.Add([.. batch]);
                owner.StartedAt.Add(startedAt);
            }
            if (owner.Remember is { } remember)
                return new CaughtUp(remember(batch), [], []) { AddedContact = owner.Adds?.Invoke(batch) ?? false };
            List<string> ids = [];
            foreach (var item in batch)
                ids.Add(item.Wrap.Id!);
            return new CaughtUp(ids, ids, []) { AddedContact = owner.Adds?.Invoke(batch) ?? false };
        }
    }
}

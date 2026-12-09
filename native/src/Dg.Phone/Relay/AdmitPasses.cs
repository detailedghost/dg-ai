namespace Dg.Phone.Relay;

public readonly record struct AdmitDecision<TValue, TDrop>(
    bool Ok,
    TValue? Value,
    TDrop? Drop,
    bool Grew,
    bool Retry
)
{
    public static AdmitDecision<TValue, TDrop> Admit(TValue value, bool grew) =>
        new(true, value, default, grew, false);

    public static AdmitDecision<TValue, TDrop> Reject(TDrop drop, bool retry) =>
        new(false, default, drop, false, retry);
}

public sealed record AdmitOutcome<TValue, TDrop>(
    IReadOnlyList<TValue> Admitted,
    IReadOnlyList<TDrop> Drops
);

public static class AdmitPasses
{
    public static AdmitOutcome<TValue, TDrop> Run<TItem, TValue, TDrop>(
        IReadOnlyList<TItem> items,
        Func<TItem, AdmitDecision<TValue, TDrop>> decide
    )
    {
        ArgumentNullException.ThrowIfNull(items);
        ArgumentNullException.ThrowIfNull(decide);
        List<TItem> pending = [.. items];
        List<TValue> admitted = [];
        List<TDrop> drops = [];
        while (true)
        {
            List<TItem> deferred = [];
            List<TDrop> deferredDrops = [];
            var grew = false;
            foreach (var item in pending)
            {
                var decision = decide(item);
                if (decision.Ok)
                {
                    admitted.Add(decision.Value!);
                    grew |= decision.Grew;
                }
                else if (decision.Retry)
                {
                    deferred.Add(item);
                    deferredDrops.Add(decision.Drop!);
                }
                else
                {
                    drops.Add(decision.Drop!);
                }
            }
            if (!grew || deferred.Count == 0)
            {
                drops.AddRange(deferredDrops);
                return new AdmitOutcome<TValue, TDrop>(admitted, drops);
            }
            pending = deferred;
        }
    }
}

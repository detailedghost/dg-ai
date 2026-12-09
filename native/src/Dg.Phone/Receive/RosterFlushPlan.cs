namespace Dg.Phone.Receive;

public sealed record RosterFlushInput(
    long Now,
    string Hash,
    int AgentCount,
    IReadOnlyList<string> Peers,
    IReadOnlyDictionary<string, string> Sent,
    PushState? State
);

public sealed record RosterFlushPlan(PushState State, IReadOnlyList<string> Send);

public static class RosterFlush
{
    public const long DebounceSeconds = 2;
    public const long DebounceMaxSeconds = 30;
    public const int Fanout = 16;

    public static RosterFlushPlan Plan(RosterFlushInput input)
    {
        ArgumentNullException.ThrowIfNull(input);
        PushState Idle(string hash) => new(false, 0, hash, input.Now, 0);
        if (input.AgentCount == 0 && input.Sent.Count == 0)
            return new RosterFlushPlan(Idle(input.Hash), []);
        var anyNeeding = false;
        foreach (var npub in input.Peers)
            anyNeeding |= Needs(input, npub);
        if (!anyNeeding)
            return new RosterFlushPlan(Idle(input.Hash), []);
        var baseState = input.State ?? new PushState(false, 0, "", input.Now, 0);
        PushState waiting;
        if (!baseState.Dirty || baseState.Hash != input.Hash)
        {
            var since = baseState.Dirty ? baseState.Since : input.Now;
            waiting = new PushState(
                true,
                Math.Min(input.Now + DebounceSeconds, since + DebounceMaxSeconds),
                input.Hash,
                since,
                0
            );
        }
        else
        {
            waiting = baseState with { Hash = input.Hash };
        }
        if (input.Now < waiting.NotBefore)
            return new RosterFlushPlan(waiting, []);
        List<string> ordered = [.. input.Peers];
        ordered.Sort(StringComparer.Ordinal);
        List<string> send = [];
        var cursor = waiting.Cursor;
        for (var step = 0; step < ordered.Count && send.Count < Fanout; step++)
        {
            var npub = ordered[(int)(cursor % ordered.Count)];
            cursor++;
            if (Needs(input, npub))
                send.Add(npub);
        }
        var more = false;
        foreach (var npub in ordered)
            more |= Needs(input, npub) && !send.Contains(npub);
        return new RosterFlushPlan(
            new PushState(
                more,
                more ? input.Now : waiting.NotBefore,
                input.Hash,
                waiting.Since,
                cursor % ordered.Count
            ),
            send
        );
    }

    private static bool Needs(RosterFlushInput input, string npub) =>
        !input.Sent.TryGetValue(npub, out var sent) || sent != input.Hash;
}

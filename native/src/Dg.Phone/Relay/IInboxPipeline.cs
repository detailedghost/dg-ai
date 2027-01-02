using Dg.Phone.Nostr;

namespace Dg.Phone.Relay;

public readonly record struct OpenedWrap(NostrEvent Wrap, NostrEvent Rumor, KeyEntry Key);

public enum LiveVerdict
{
    Known,
    Held,
    Stranger,
    Admitted,
    Rejected,
}

/// <param name="Remembered">Each wrap that catch-up must not fetch again.</param>
/// <param name="Stored">Each wrap that has a message row.</param>
/// <param name="Controls">Each control wrap that catch-up handled.</param>
public readonly record struct CaughtUp(
    IReadOnlyList<string> Remembered,
    IReadOnlyList<string> Stored,
    IReadOnlyList<string> Controls
)
{
    /// <summary>True when the batch admitted a caller that was not a contact.</summary>
    public bool AddedContact { get; init; }
}

public interface ICatchUpSession
{
    CaughtUp Apply(
        IReadOnlyList<OpenedWrap> batch,
        IReadOnlyList<KeyEntry> keys,
        long startedAt
    );
}

public interface IInboxPipeline
{
    ICatchUpSession BeginCatchUp();

    LiveVerdict AdmitLive(NostrEvent wrap, IReadOnlyList<KeyEntry> keys, long now);

    /// <summary>True while the message of the wrap has a row that did not expire.</summary>
    bool Keeps(NostrEvent wrap, IReadOnlyList<KeyEntry> keys);
}

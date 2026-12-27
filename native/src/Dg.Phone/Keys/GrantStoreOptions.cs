using Dg.Core.Daemon;

namespace Dg.Phone.Keys;

public sealed record GrantStoreOptions(TimeSpan Connect, TimeSpan Request, TimeSpan Health)
{
    public static GrantStoreOptions Default { get; } =
        new(TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(10), TimeSpan.FromMilliseconds(1500));

    public TimeSpan Lookup { get; init; } = TimeSpan.FromSeconds(1);

    internal IProcessControl Control { get; init; } = SystemProcessControl.Instance;
}

namespace Dg.Core.Abstractions;

public static class CoreHandoff
{
    private static readonly AsyncLocal<Dictionary<string, string>?> Slot = new();

    public static IReadOnlyDictionary<string, string> Pending => Slot.Value ?? [];

    public static void Begin() => Slot.Value = [];

    public static void Offer(string name, string value)
    {
        ArgumentException.ThrowIfNullOrEmpty(name);
        ArgumentNullException.ThrowIfNull(value);
        if (Slot.Value is { } pending)
            pending[name] = value;
    }
}

namespace Dg.Spikes.Tray;

public sealed record SniPixmap(int Width, int Height, byte[] Argb);

public sealed class SniItem
{
    public const string ItemPath = "/StatusNotifierItem";
    public const string MenuPath = "/MenuBar";
    public const string WatcherName = "org.kde.StatusNotifierWatcher";
    public const string WatcherPath = "/StatusNotifierWatcher";

    public string Id { get; init; } = "dg-tray-spike";

    public string Title { get; init; } = "DeeGee spike";

    public volatile SniPixmap Icon = new(1, 1, [255, 0, 0, 0]);

    public volatile bool ItemIsMenu;

    public Action<int, int>? Activated { get; set; }

    public Action<string>? Log { get; set; }

    public static string[] MenuLabels { get; } = ["One", "Two", "Three"];
}

public interface ISniHost : IAsyncDisposable
{
    string BusName { get; }

    Task StartAsync(SniItem item, CancellationToken ct);

    Task NewIconAsync(CancellationToken ct);

    Task PropertiesChangedAsync(CancellationToken ct);
}

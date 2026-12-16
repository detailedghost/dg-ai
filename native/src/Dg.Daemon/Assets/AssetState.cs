namespace Dg.Daemon.Assets;

/// <summary>Bun keeps no asset data in process memory; rows and files stay behind effects.</summary>
public sealed record AssetState
{
    public static AssetState Empty { get; } = new();
}

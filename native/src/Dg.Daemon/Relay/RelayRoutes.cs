using Dg.Daemon.Wire;

namespace Dg.Daemon.Relay;

public static class RelayRoutes
{
    public static IReadOnlyList<RelayFeatureId> Features { get; } = [RelayFeatureId.Inbox, RelayFeatureId.Proto, RelayFeatureId.PwExt];

    private static readonly Dictionary<string, RelayRoute> Table = Build();

    public static RelayRoute? Find(string? type) => type is not null && Table.TryGetValue(type, out var route) ? route : null;

    public static RelayFeature WireOf(RelayFeatureId feature) =>
        feature switch
        {
            RelayFeatureId.Inbox => RelayFeatures.Inbox,
            RelayFeatureId.Proto => RelayFeatures.Proto,
            _ => RelayFeatures.PwExt,
        };

    public static string NameOf(RelayFeatureId feature) => WireOf(feature).Name;

    public static string? TypeOf(RelayFeatureId feature, RelayRole role) =>
        WireOf(feature).Frames.TryGetValue(RoleName(role), out var type) ? type : null;

    private static string RoleName(RelayRole role) =>
        role switch
        {
            RelayRole.CliRequest => "cliRequest",
            RelayRole.CliResult => "cliResult",
            RelayRole.CliCancel => "cliCancel",
            RelayRole.BrowserRequest => "browserRequest",
            RelayRole.BrowserResult => "browserResult",
            RelayRole.BrowserCancel => "browserCancel",
            _ => "browserProgress",
        };

    private static Dictionary<string, RelayRoute> Build()
    {
        var table = new Dictionary<string, RelayRoute>(StringComparer.Ordinal);
        foreach (var feature in Features)
        {
            foreach (var role in Enum.GetValues<RelayRole>())
            {
                if (TypeOf(feature, role) is not { } type)
                    continue;
                if (!table.TryAdd(type, new RelayRoute(feature, role)))
                    throw new InvalidOperationException($"relay frame type {type} is registered twice");
            }
        }
        return table;
    }
}

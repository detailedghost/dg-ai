using Dg.Daemon.Assets;
using Dg.Daemon.Credentials;
using Dg.Daemon.Dispatch;
using Dg.Daemon.Http;
using Dg.Daemon.Jobs;
using Dg.Daemon.Overwatch;
using Dg.Daemon.Services;
using Dg.Daemon.Relay;
using Dg.Daemon.Serve;
using Dg.Daemon.Sessions;
using Dg.Daemon.Settings;
using Dg.Daemon.Sockets;

namespace Dg.Daemon.State;

public static class RootReducer
{
    public static IReadOnlyList<AreaReducer> Areas { get; } =
        [
            new("Sessions", SessionsReducer.Handles, SessionsReducer.Reduce),
            new("Sockets", SocketsReducer.Handles, SocketsReducer.Reduce),
            new("Relay", RelayReducer.Handles, RelayReducer.Reduce),
            new("Assets", AssetReducer.Handles, AssetReducer.Reduce),
            new("Serve", ServeReducer.Handles, ServeReducer.Reduce),
            new("Http", HttpReducer.Handles, HttpReducer.Reduce),
            new("Settings", SettingsRoutes.Handles, SettingsRoutes.Reduce),
            new("Credentials", CredentialsReducer.Handles, CredentialsReducer.Reduce),
            new("Jobs", JobsReducer.Handles, JobsReducer.Reduce),
            new("Services", ServicesReducer.Handles, ServicesReducer.Reduce),
            new("Refresh", ServiceRefresh.Handles, ServiceRefresh.Reduce),
            new("Dispatch", DispatchReducer.Handles, DispatchReducer.Reduce),
            new("Overwatch", OverwatchReducer.Handles, OverwatchReducer.Reduce),
        ];

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        Reduce(Areas, state, message, facts);

    internal static ReduceResult Reduce(
        IReadOnlyList<AreaReducer> areas,
        DaemonState state,
        IDaemonMessage message,
        MessageFacts facts
    )
    {
        ArgumentNullException.ThrowIfNull(areas);
        ArgumentNullException.ThrowIfNull(state);
        ArgumentNullException.ThrowIfNull(message);
        var current = state;
        List<IDaemonEffect>? effects = null;
        var handled = false;
        for (var i = 0; i < areas.Count; i++)
        {
            var area = areas[i];
            if (!area.Handles(message))
                continue;
            handled = true;
            var result = area.Reduce(current, message, facts);
            current = result.State;
            if (result.Effects.Count > 0)
            {
                effects ??= [];
                effects.AddRange(result.Effects);
            }
        }
        return handled
            ? new ReduceResult(current, effects ?? [])
            : throw new InvalidOperationException($"unhandled message {message.GetType().Name}");
    }
}

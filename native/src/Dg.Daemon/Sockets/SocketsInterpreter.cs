using Dg.Daemon.Config;
using Dg.Daemon.Http;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;

namespace Dg.Daemon.Sockets;

public sealed class SocketsInterpreter(string configPath) : IEffectInterpreter
{
    public bool Handles(IDaemonEffect effect) => effect is PinOrigin or PinOriginForUpgrade;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        switch (effect)
        {
            case PinOriginForUpgrade upgrade:
                OriginPin.PinIfUnset(configPath, upgrade.Origin);
                return new UpgradePinned(upgrade.RequestId, upgrade.CanUpgrade);
            case PinOrigin pin:
                OriginPin.PinIfUnset(configPath, pin.Origin);
                break;
        }
        return null;
    }
}

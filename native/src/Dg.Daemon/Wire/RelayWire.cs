using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public static class RelayWire
{
    public static bool IsRelayType(string type) => false;

    public static bool IsInbound(string type) => false;

    public static WireResult<JsValue> Validate(string type, JsValue frame, string path)
    {
        ArgumentNullException.ThrowIfNull(type);
        ArgumentNullException.ThrowIfNull(frame);
        return WireResult<JsValue>.Fail("not a relay frame");
    }
}

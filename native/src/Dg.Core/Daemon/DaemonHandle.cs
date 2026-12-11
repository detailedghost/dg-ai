using Dg.Core.Json;

namespace Dg.Core.Daemon;

public sealed record DaemonVersions(string Package, double Protocol);

public sealed record DaemonHandle(double Pid, double Port, string InstanceId, DaemonVersions Versions)
{
    public static DaemonHandle? Validate(JsValue value)
    {
        ArgumentNullException.ThrowIfNull(value);
        if (
            value.Kind != JsKind.Object
            || value.TryGetProperty("token", out _)
            || !TryFinite(value, "pid", out var pid)
            || !TryFinite(value, "port", out var port)
            || !TryText(value, "instanceId", out var instanceId)
            || instanceId.Length == 0
            || !value.TryGetProperty("versions", out var versions)
            || versions!.Kind != JsKind.Object
            || !TryText(versions, "package", out var package)
            || !TryFinite(versions, "protocol", out var protocol)
        )
            return null;
        return new DaemonHandle(pid, port, instanceId, new DaemonVersions(package, protocol));
    }

    private static bool TryFinite(JsValue owner, string name, out double number)
    {
        number = 0;
        if (!owner.TryGetProperty(name, out var found) || found!.Kind != JsKind.Number)
            return false;
        number = found.AsNumber();
        return double.IsFinite(number);
    }

    private static bool TryText(JsValue owner, string name, out string text)
    {
        text = "";
        if (!owner.TryGetProperty(name, out var found) || found!.Kind != JsKind.String)
            return false;
        text = found.AsString();
        return true;
    }
}

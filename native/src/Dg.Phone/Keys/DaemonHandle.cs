using System.Diagnostics.CodeAnalysis;
using System.Text.Json;

namespace Dg.Phone.Keys;

internal sealed record DaemonHandle(int Port, string InstanceId, double Protocol)
{
    private const double MaxPort = 65535;

    public static bool TryRead(string path, [NotNullWhen(true)] out DaemonHandle? handle)
    {
        handle = null;
        try
        {
            using var document = JsonDocument.Parse(File.ReadAllText(path));
            var root = document.RootElement;
            if (
                root.ValueKind != JsonValueKind.Object
                || root.TryGetProperty("token", out _)
                || !Number(root, "pid", out _)
                || !Number(root, "port", out var port)
                || !double.IsInteger(port)
                || port is < 1 or > MaxPort
                || !root.TryGetProperty("instanceId", out var instance)
                || instance.ValueKind != JsonValueKind.String
                || string.IsNullOrEmpty(instance.GetString())
                || !root.TryGetProperty("versions", out var versions)
                || versions.ValueKind != JsonValueKind.Object
                || !versions.TryGetProperty("package", out var package)
                || package.ValueKind != JsonValueKind.String
                || !Number(versions, "protocol", out var protocol)
            )
                return false;
            handle = new DaemonHandle((int)port, instance.GetString()!, protocol);
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException)
        {
            return false;
        }
    }

    private static bool Number(JsonElement root, string name, out double value)
    {
        value = 0;
        return root.TryGetProperty(name, out var element)
            && element.ValueKind == JsonValueKind.Number
            && element.TryGetDouble(out value)
            && double.IsFinite(value);
    }
}

using System.Diagnostics.CodeAnalysis;
using System.Net.Http;
using System.Text.Json;
using Dg.Core.Daemon;

namespace Dg.Phone.Keys;

internal sealed record DaemonHandle(int Pid, int Port, string InstanceId, double Protocol)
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
                || !Number(root, "pid", out var pid)
                || !double.IsInteger(pid)
                || pid is < 1 or > int.MaxValue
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
            handle = new DaemonHandle((int)pid, (int)port, instance.GetString()!, protocol);
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException)
        {
            return false;
        }
    }

    public async Task<bool> IsTrustedAsync(GrantStoreOptions options, CancellationToken cancellationToken) =>
        options.Control.Send(Pid, ProcessSignal.Probe) == SignalResult.Delivered
        && await IsLiveAsync(options.Health, cancellationToken);

    public async Task<bool> IsLiveAsync(TimeSpan health, CancellationToken cancellationToken)
    {
        using var client = new HttpClient(new SocketsHttpHandler { UseProxy = false, AllowAutoRedirect = false });
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(health);
        try
        {
            using var response = await client.GetAsync(
                $"http://127.0.0.1:{Port}/healthz",
                timeout.Token
            );
            if (!response.IsSuccessStatusCode)
                return false;
            using var body = JsonDocument.Parse(
                await response.Content.ReadAsStringAsync(timeout.Token)
            );
            return body.RootElement.ValueKind == JsonValueKind.Object
                && body.RootElement.TryGetProperty("instanceId", out var instance)
                && instance.ValueKind == JsonValueKind.String
                && instance.GetString() == InstanceId;
        }
        catch (Exception e)
            when (e is HttpRequestException or OperationCanceledException or JsonException)
        {
            cancellationToken.ThrowIfCancellationRequested();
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

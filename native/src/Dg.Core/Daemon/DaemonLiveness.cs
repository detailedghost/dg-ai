using Dg.Core.Json;

namespace Dg.Core.Daemon;

public static class DaemonLiveness
{
    public static readonly TimeSpan Timeout = TimeSpan.FromMilliseconds(1500);

    public const string HealthPath = "/healthz";

    public static async Task<bool> IsLiveAsync(
        DaemonHandle handle,
        ILoopbackHttp? client = null,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentNullException.ThrowIfNull(handle);
        if (handle.Port is < 1 or > 65535 || handle.Port != Math.Truncate(handle.Port))
            return false;
        var port = (int)handle.Port;
        try
        {
            var answer = await (client ?? new LoopbackHttp())
                .GetAsync(port, HealthPath, $"127.0.0.1:{port}", Timeout, cancellationToken)
                .ConfigureAwait(false);
            return answer.Status is >= 200 and <= 299
                && JsJson.TryParse(answer.Body.Span, out var body)
                && body!.TryGetProperty("instanceId", out var id)
                && id!.Kind == JsKind.String
                && id.AsString() == handle.InstanceId;
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return false;
        }
    }
}

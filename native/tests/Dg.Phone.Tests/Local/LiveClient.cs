using Dg.Phone.Local;

namespace Dg.Phone.Tests.Local;

internal static class LiveClient
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);

    /// <summary>Connects to a server that runs, and tries again when a busy machine passes the short connect limit.</summary>
    public static async ValueTask<LocalClient> ConnectAsync(string phoneRoot, CancellationToken ct, TimeProvider? time = null)
    {
        var deadline = Environment.TickCount64 + (long)Limit.TotalMilliseconds;
        while (true)
        {
            if (await LocalClient.ConnectAsync(phoneRoot, time ?? TimeProvider.System, ct) is { } client)
                return client;
            if (Environment.TickCount64 >= deadline)
                throw new InvalidOperationException("no listener answered");
            await Task.Delay(20, ct);
        }
    }
}

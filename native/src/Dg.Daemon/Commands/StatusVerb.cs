using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Errors;
using Dg.Daemon.Http;

namespace Dg.Daemon.Commands;

/// <summary>Port of cmdStatus.</summary>
public static class StatusVerb
{
    private const string StatusPath = "/status";

    public static async ValueTask<int> RunAsync(LifecycleHost host, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        var resolved = await DaemonResolver.ResolveLiveAsync(host.Paths, host.Control, host.Output, LoopbackHttp.Shared, ct).ConfigureAwait(false);
        if (resolved is null)
            return 0;
        var handle = resolved.Handle;
        if (!resolved.Live)
        {
            host.Say($"dg daemon (pid {JsNumberText.Of(handle.Pid)}) does not answer \u2014 run dg daemon stop --force");
            return 0;
        }
        var port = (int)handle.Port;
        var answer = await LoopbackHttp
            .Shared.GetAsync(port, StatusPath, DaemonStartup.LoopbackHostHeader(port), Timeout.InfiniteTimeSpan, ct)
            .ConfigureAwait(false);
        if (!JsJson.TryParse(answer.Body.Span, out var body))
            throw new DaemonCliException("the daemon answered /status with a body that is not JSON");
        host.Say(Encoding.UTF8.GetString(JsJson.Stringify(body!, 2)));
        return 0;
    }
}

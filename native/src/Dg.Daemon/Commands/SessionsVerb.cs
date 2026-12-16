using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Redact;
using Dg.Daemon.Errors;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Commands;

/// <summary>Port of commands/sessions.ts.</summary>
public static class SessionsVerb
{
    private const string ClearPath = "/sessions/clear";

    public static async ValueTask<int> ClearAsync(LifecycleHost host, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        if (PidFile.Read(host.Paths.PidPath) is not { } handle)
            return Fail(host, "dg daemon: no daemon is running");
        var port = (int)handle.Port;
        IReadOnlyList<KeyValuePair<string, string>> headers = OwnerToken.Read(host.Paths) is { } owner ? [new(CliWire.OwnerTokenHeader, owner)] : [];
        var answer = await LoopbackHttp
            .Shared.SendAsync(port, "POST", ClearPath, DaemonStartup.LoopbackHostHeader(port), headers, Timeout.InfiniteTimeSpan, ct)
            .ConfigureAwait(false);
        if (answer.Status is < 200 or > 299)
            return Fail(host, $"dg daemon: could not clear sessions: {answer.Status} {Redaction.Text(Encoding.UTF8.GetString(answer.Body.Span))}");
        if (!JsJson.TryParse(answer.Body.Span, out var body))
            throw new DaemonCliException("the daemon answered /sessions/clear with a body that is not JSON");
        var closed = body!.TryGetProperty("closed", out var list) && list is { Kind: JsKind.Array } ? list.Items.Count : 0;
        host.Say($"cleared {closed} disconnected session{(closed == 1 ? "" : "s")}");
        return 0;
    }

    private static int Fail(LifecycleHost host, string line)
    {
        host.Error.WriteLine(line);
        host.Error.Flush();
        return 1;
    }
}

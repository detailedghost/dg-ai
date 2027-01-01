using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Redact;
using Dg.Daemon.Settings;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Commands;

public static class SettingsVerb
{
    public static async ValueTask<int> RunAsync(LifecycleHost host, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        if (PidFile.Read(host.Paths.PidPath) is not { } handle || !await DaemonLiveness.IsLiveAsync(handle, LoopbackHttp.Shared, ct).ConfigureAwait(false))
            return Fail(host, "no daemon is running");
        try
        {
            return await OpenAsync(host, (int)handle.Port, ct).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return Fail(host, "the daemon did not answer in time. Next: run the command again.");
        }
    }

    private static async Task<int> OpenAsync(LifecycleHost host, int port, CancellationToken ct)
    {
        IReadOnlyList<KeyValuePair<string, string>> headers = OwnerToken.Read(host.Paths) is { } owner ? [new(CliWire.OwnerTokenHeader, owner)] : [];
        var answer = await LoopbackHttp
            .Shared.SendAsync(port, "POST", SettingsRoutes.CodePath, DaemonStartup.LoopbackHostHeader(port), headers, host.Timeouts.SettingsTimeout, ct)
            .ConfigureAwait(false);
        if (answer.Status == 404)
            return Fail(host, "settings need the native daemon.");
        if (answer.Status != 200)
            return Fail(host, $"could not open settings: {answer.Status} {Redaction.Text(Encoding.UTF8.GetString(answer.Body.Span))}");
        if (!JsJson.TryParse(answer.Body.Span, out var body) || !body!.TryGetProperty("code", out var code) || code is not { Kind: JsKind.String })
            return Fail(host, $"the daemon answered {SettingsRoutes.CodePath} with no code");
        host.Say($"http://127.0.0.1:{port}{SettingsRoutes.PagePath}#code={code.AsString()}");
        return 0;
    }

    private static int Fail(LifecycleHost host, string line)
    {
        host.Error.WriteLine($"dg daemon: {line}");
        host.Error.Flush();
        return 1;
    }
}

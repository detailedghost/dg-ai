using System.Buffers;
using System.Collections.Immutable;
using System.Net.Sockets;
using Dg.Core.Credentials;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Core.Redact;
using Dg.Daemon.Errors;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Credentials;

public sealed record JobCredentialStatus(string Prefix, string Grant, ImmutableArray<CredentialSummary> Credentials);

public sealed record GrantAnswer(bool Created, string Path);

/// <summary>createJobCredentialClient of job-credentials-client.ts over the loopback client; the body is written by a writer, never from a record.</summary>
public sealed class JobCredentialClient(DgPaths paths, string job, ILoopbackHttp http)
{
    public const string OlderDaemonText = "this dg daemon is older than the CLI — run dg daemon restart";
    public const string NotRunningText = "dg daemon is not running; start it with dg daemon start";
    private static readonly TimeSpan RequestTimeout = TimeSpan.FromMilliseconds(10_000);

    public async Task<JobCredentialStatus> StatusAsync(CancellationToken ct)
    {
        var body = await RequestAsync("status", null, null, null, ct).ConfigureAwait(false);
        var credentials = ImmutableArray.CreateBuilder<CredentialSummary>();
        if (body.TryGetProperty("credentials", out var list) && list is { Kind: JsKind.Array })
        {
            foreach (var item in list.Items)
            {
                item.TryGetProperty("meta", out var meta);
                credentials.Add(new CredentialSummary(Text(item, "name"), meta is { Kind: JsKind.Object } ? meta : JsRecords.Object([]), Text(item, "updatedAt")));
            }
        }
        return new JobCredentialStatus(Text(body, "prefix"), Text(body, "grant"), credentials.ToImmutable());
    }

    public async Task SetAsync(string name, Secret value, JsValue? meta, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(value);
        SecretRegistry.Default.Note(value.Reveal());
        await RequestAsync("set", name, value, meta, ct).ConfigureAwait(false);
    }

    public async Task<bool> DeleteAsync(string name, CancellationToken ct)
    {
        var body = await RequestAsync("delete", name, null, null, ct).ConfigureAwait(false);
        return body.TryGetProperty("deleted", out var deleted) && deleted is { Kind: JsKind.Boolean } && deleted.AsBoolean();
    }

    public async Task<GrantAnswer> EnsureGrantAsync(CancellationToken ct) => Grant(await RequestAsync("ensure-grant", null, null, null, ct).ConfigureAwait(false));

    public async Task<GrantAnswer> RotateGrantAsync(CancellationToken ct) => Grant(await RequestAsync("rotate-grant", null, null, null, ct).ConfigureAwait(false));

    private static GrantAnswer Grant(JsValue body) =>
        new(body.TryGetProperty("created", out var created) && created is { Kind: JsKind.Boolean } && created.AsBoolean(), Text(body, "path"));

    private static string Text(JsValue owner, string name) => owner.TryGetProperty(name, out var value) && value is { Kind: JsKind.String } ? value.AsString() : "";

    private async Task<JsValue> RequestAsync(string operation, string? name, Secret? value, JsValue? meta, CancellationToken ct)
    {
        var handle = PidFile.Read(paths.PidPath) ?? throw new DaemonCliException(NotRunningText);
        var owner = OwnerToken.Read(paths) ?? throw new DaemonCliException("No owner token found. Run dg daemon start, then try again.");
        var port = (int)handle.Port;
        var buffer = new ArrayBufferWriter<byte>();
        Write(buffer, operation, name, value, meta);
        LoopbackResponse answer;
        try
        {
            answer = await http.SendAsync(
                    port,
                    "POST",
                    $"/jobs/{Uri.EscapeDataString(job)}/credentials",
                    DaemonStartup.LoopbackHostHeader(port),
                    [new("Content-Type", "application/json"), new(CliWire.OwnerTokenHeader, owner)],
                    buffer.WrittenMemory,
                    RequestTimeout,
                    ct
                )
                .ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            var suffix = operation == "status" ? "" : "; the change may have been stored";
            throw new DaemonCliException($"dg daemon did not answer within 10 s for the credentials of job \"{job}\"{suffix}");
        }
        catch (Exception failure) when (failure is SocketException or IOException)
        {
            throw new DaemonCliException(NotRunningText);
        }
        finally
        {
            buffer.Clear();
        }
        JsJson.TryParse(answer.Body.Span, out var body);
        if (answer.Status is >= 200 and <= 299)
            return body ?? JsRecords.Object([]);
        var error = body is not null && body.TryGetProperty("ok", out var ok) && ok is { Kind: JsKind.Boolean } && !ok.AsBoolean()
            && body.TryGetProperty("error", out var text) && text is { Kind: JsKind.String }
            ? text.AsString()
            : null;
        if (answer.Status == 404 && error is null)
            throw new DaemonCliException(OlderDaemonText);
        throw new DaemonCliException(error ?? $"dg daemon answered {answer.Status} for the credentials of job \"{job}\"");
    }

    private static void Write(IBufferWriter<byte> sink, string operation, string? name, Secret? value, JsValue? meta)
    {
        var writer = new JsJsonWriter(sink);
        writer.BeginObject();
        writer.PropertyName("operation");
        writer.String(operation);
        if (name is not null)
        {
            writer.PropertyName("name");
            writer.String(name);
        }
        if (value is not null)
        {
            writer.PropertyName("value");
            writer.String(value.Reveal());
        }
        if (meta is not null)
        {
            writer.PropertyName("meta");
            writer.Value(meta);
        }
        writer.EndObject();
    }
}

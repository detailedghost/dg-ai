using System.Text.Json;
using Dg.Core.Files;
using Dg.Core.Paths;

namespace Dg.Phone.Keys;

internal sealed record CliSession(int Port, string SessionId, string Token);

internal sealed record SessionRecord(
    string SessionId,
    string Token,
    string Cwd,
    string? FriendlyName
);

internal sealed class CliSessionResolver(
    DgPaths paths,
    IReadOnlyDictionary<string, string?> env,
    string cwd,
    GrantStoreOptions options
)
{
    internal const double ProtocolVersion = 1;

    public async ValueTask<CliSession?> ResolveAsync(CancellationToken cancellationToken)
    {
        if (
            !DaemonHandle.TryRead(paths.PidPath, out var handle)
            || handle.Protocol != ProtocolVersion
        )
            return null;
        if (!await handle.IsTrustedAsync(options, cancellationToken))
            return null;
        var records = await FetchLocalAsync(handle.Port, null, cancellationToken);
        if (records.Count == 0)
            records = ReadSessionFiles();
        var requested =
            env.TryGetValue("DG_SESSION_ID", out var id) && !string.IsNullOrEmpty(id) ? id : null;
        var chosen = requested is null ? SelectSole(records) : FindByRef(records, requested);
        if (chosen is null)
            return null;
        var token = chosen.Token;
        if (token.Length == 0)
        {
            var detailed = await FetchLocalAsync(handle.Port, chosen.SessionId, cancellationToken);
            token = detailed.Count > 0 ? detailed[0].Token : "";
        }
        return token.Length == 0 ? null : new CliSession(handle.Port, chosen.SessionId, token);
    }

    private async Task<List<SessionRecord>> FetchLocalAsync(
        int port,
        string? sessionId,
        CancellationToken cancellationToken
    )
    {
        var owner = ReadOwnerToken();
        if (owner is null)
            return [];
        var query = sessionId is null ? "" : $"?session={Uri.EscapeDataString(sessionId)}";
        using var client = new HttpClient(new SocketsHttpHandler { UseProxy = false, AllowAutoRedirect = false });
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(options.Lookup);
        using var request = new HttpRequestMessage(
            HttpMethod.Get,
            $"http://127.0.0.1:{port}/sessions/local{query}"
        );
        request.Headers.Add("X-Dg-Owner-Token", owner);
        try
        {
            using var response = await client.SendAsync(request, timeout.Token);
            if (!response.IsSuccessStatusCode)
                return [];
            using var body = JsonDocument.Parse(
                await response.Content.ReadAsStringAsync(timeout.Token)
            );
            return ReadRecords(body.RootElement);
        }
        catch (Exception e)
            when (e is HttpRequestException or OperationCanceledException or JsonException)
        {
            cancellationToken.ThrowIfCancellationRequested();
            return [];
        }
    }

    private string? ReadOwnerToken()
    {
        try
        {
            var token = PrivateFile.ReadAllText(Path.Join(paths.DaemonDir, "owner.token")).Trim();
            return token.Length == 0 ? null : token;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static List<SessionRecord> ReadRecords(JsonElement root)
    {
        List<SessionRecord> records = [];
        if (
            root.ValueKind != JsonValueKind.Object
            || !root.TryGetProperty("sessions", out var sessions)
            || sessions.ValueKind != JsonValueKind.Array
        )
            return records;
        foreach (var entry in sessions.EnumerateArray())
        {
            if (Read(entry, tokenRequired: false) is { } record)
                records.Add(record);
        }
        return records;
    }

    private List<SessionRecord> ReadSessionFiles()
    {
        List<SessionRecord> records = [];
        string[] files;
        try
        {
            files = Directory.GetFileSystemEntries(paths.SessionsDir);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return records;
        }
        foreach (var file in files)
        {
            if (!file.EndsWith(".json", StringComparison.Ordinal))
                continue;
            try
            {
                using var document = JsonDocument.Parse(PrivateFile.ReadAllText(file));
                if (Read(document.RootElement, tokenRequired: true) is { } record)
                    records.Add(record);
            }
            catch (Exception e)
                when (e is IOException or UnauthorizedAccessException or JsonException)
            { }
        }
        return records;
    }

    private static SessionRecord? Read(JsonElement entry, bool tokenRequired)
    {
        if (
            entry.ValueKind != JsonValueKind.Object
            || Text(entry, "sessionId") is not { } sessionId
            || Text(entry, "cwd") is not { } cwd
            || Text(entry, "agentIdentity") is null
        )
            return null;
        var token = Text(entry, "token");
        if (token is null && tokenRequired)
            return null;
        return new SessionRecord(
            sessionId,
            token ?? "",
            cwd,
            Text(entry, "friendlyName") is { Length: > 0 } name ? name : null
        );
    }

    private static string? Text(JsonElement entry, string name) =>
        entry.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;

    private static SessionRecord? FindByRef(List<SessionRecord> records, string reference)
    {
        foreach (var record in records)
        {
            if (record.SessionId == reference)
                return record;
        }
        foreach (var record in records)
        {
            if (record.FriendlyName == reference)
                return record;
        }
        return null;
    }

    private SessionRecord? SelectSole(List<SessionRecord> records)
    {
        if (RealPath.Resolve(cwd) is not { } here)
            return null;
        SessionRecord? match = null;
        var count = 0;
        foreach (var record in records)
        {
            if (RealPath.Resolve(record.Cwd) == here)
            {
                match = record;
                count++;
            }
        }
        return count == 1 ? match : null;
    }
}

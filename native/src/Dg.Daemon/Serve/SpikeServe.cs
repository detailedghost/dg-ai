using System.Security.Cryptography;
using Dg.Core.Abstractions;
using Dg.Core.Paths;
using Dg.Daemon.Host;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Serve;

internal static class SpikeServe
{
    private const string RefusedBody = "refused: Host header is not the loopback authority";
    private const int ProtocolVersion = 1;
    private const int GcmKeyBytes = 32;
    private const int GcmNonceBytes = 12;
    private const int GcmTagBytes = 16;
    private const int MaxPort = 65_535;
    private static readonly string[] LoopbackHosts = ["127.0.0.1", "localhost", "[::1]"];

    public static async ValueTask<int> RunAsync(IReadOnlyDictionary<string, string?> env, CancellationToken ct)
    {
        if (!TryPort(env, out var port) || DgPaths.Resolve(DgPathSeams.Current(env)) is not { IsOk: true } resolved)
            return ExitCodes.NotNative;
        using var db = OpenWal(resolved.Value!.DbPath);
        EncryptOnce();
        await using var host = new SocketHost();
        host.Bind(port);
        var handler = new Handler(port, Guid.NewGuid().ToString("D"), Guid.NewGuid().ToString("D"));
        await host.ServeAsync(handler, ct).ConfigureAwait(false);
        return 0;
    }

    private static bool TryPort(IReadOnlyDictionary<string, string?> env, out int port)
    {
        port = 0;
        return env.TryGetValue("DG_PORT", out var raw)
            && int.TryParse(raw, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out port)
            && port is > 0 and <= MaxPort;
    }

    private static SqliteConnection OpenWal(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var connection = new SqliteConnection(
            new SqliteConnectionStringBuilder { DataSource = path, Pooling = false }.ToString()
        );
        connection.Open();
        using var command = connection.CreateCommand();
        command.CommandText = "PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS spike (id INTEGER PRIMARY KEY);";
        command.ExecuteNonQuery();
        return connection;
    }

    private static void EncryptOnce()
    {
        Span<byte> key = stackalloc byte[GcmKeyBytes];
        Span<byte> nonce = stackalloc byte[GcmNonceBytes];
        Span<byte> tag = stackalloc byte[GcmTagBytes];
        RandomNumberGenerator.Fill(key);
        RandomNumberGenerator.Fill(nonce);
        Span<byte> plain = "spike"u8.ToArray();
        Span<byte> cipher = stackalloc byte[plain.Length];
        using var gcm = new AesGcm(key, GcmTagBytes);
        gcm.Encrypt(nonce, plain, cipher, tag);
    }

    private sealed class Handler(int port, string instanceId, string daemonId) : IDaemonHandler
    {
        public ValueTask<DaemonResponse> HandleAsync(DaemonRequest request, CancellationToken ct) =>
            ValueTask.FromResult(Route(request));

        public async ValueTask OnSocketAsync(DaemonRequest request, IDaemonSocket socket, CancellationToken ct)
        {
            while (await socket.ReceiveTextAsync(ct).ConfigureAwait(false) is { } frame)
                await socket.SendTextAsync(frame, ct).ConfigureAwait(false);
        }

        private DaemonResponse Route(DaemonRequest request)
        {
            var loopback = IsLoopbackHost(request.Header("Host"));
            if (request.Path == "/healthz")
            {
                return !loopback || IsBrowserOrigin(request.Header("Origin"))
                    ? DaemonResponse.Empty(204)
                    : DaemonResponse.Json(
                        $$"""{"daemon":"dg-daemon","protocolVersion":{{ProtocolVersion}},"instanceId":"{{instanceId}}","daemonId":"{{daemonId}}"}"""
                    );
            }
            if (!loopback)
                return DaemonResponse.Text(400, RefusedBody);
            return request.Path == "/ws" ? DaemonResponse.Upgrade() : DaemonResponse.Empty(404);
        }

        private bool IsLoopbackHost(string? header)
        {
            if (string.IsNullOrEmpty(header))
                return false;
            var authority = header.Trim().ToLowerInvariant();
            foreach (var host in LoopbackHosts)
            {
                if (authority == $"{host}:{port}")
                    return true;
            }
            return false;
        }

        private static bool IsBrowserOrigin(string? origin) =>
            origin is not null
            && Uri.TryCreate(origin, UriKind.Absolute, out var uri)
            && uri.Scheme is "http" or "https";
    }
}

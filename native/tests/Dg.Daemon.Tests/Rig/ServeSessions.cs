using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Dg.Core.Daemon;
using Dg.Core.Paths;
using Dg.Daemon.Tests.Serve;

namespace Dg.Daemon.Tests.Rig;

internal static class ServeSessions
{
    private static readonly Lazy<string> FakeBin = new(MakeFakeBin);

    private static string MakeFakeBin()
    {
        var dir = Directory.CreateTempSubdirectory("dg-fake-tools-").FullName;
        foreach (var tool in new[] { "systemctl", "launchctl", "loginctl", "secret-tool" })
        {
            var path = Path.Combine(dir, tool);
            File.WriteAllText(path, "#!/bin/sh\nexit 0\n");
            if (!OperatingSystem.IsWindows())
                File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
        return dir;
    }

    public static ServeRun NewRun(Action<Dictionary<string, string?>>? tweak = null, bool start = true, IHttpHost? host = null) =>
        new(
            host: host,
            start: start,
            tweak: env =>
            {
                env["PATH"] = $"{FakeBin.Value}{Path.PathSeparator}/usr/bin{Path.PathSeparator}/bin";
                tweak?.Invoke(env);
            }
        );

    public static DgPaths PathsOf(ServeRun run) => DgPaths.Resolve(DgPathSeams.Current(run.Env)).Value!;

    public static string OwnerOf(ServeRun run) => OwnerToken.Read(PathsOf(run)) ?? throw new InvalidOperationException("no owner token yet");

    private static HttpClient Client(int port) => new() { BaseAddress = new Uri($"http://127.0.0.1:{port}"), Timeout = TimeSpan.FromSeconds(20) };

    public static async Task<JsonElement> StartAsync(ServeRun run, string cwd, CancellationToken ct)
    {
        var handle = await run.WaitForPidFileAsync();
        using var client = Client((int)handle.Port);
        using var request = new HttpRequestMessage(HttpMethod.Post, "/start") { Content = new StringContent($"{{\"cwd\":\"{JsonEncodedText.Encode(cwd)}\"}}", Encoding.UTF8, "application/json") };
        request.Headers.Host = $"127.0.0.1:{(int)handle.Port}";
        request.Headers.Add("X-Dg-Owner-Token", OwnerOf(run));
        using var response = await client.SendAsync(request, ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct)).RootElement.Clone();
    }

    public static async Task<List<JsonElement>> ListLocalAsync(ServeRun run, CancellationToken ct)
    {
        var handle = await run.WaitForPidFileAsync();
        using var client = Client((int)handle.Port);
        using var request = new HttpRequestMessage(HttpMethod.Get, "/sessions/local");
        request.Headers.Host = $"127.0.0.1:{(int)handle.Port}";
        request.Headers.Add("X-Dg-Owner-Token", OwnerOf(run));
        using var response = await client.SendAsync(request, ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct)).RootElement;
        return [.. body.GetProperty("sessions").EnumerateArray().Select(item => item.Clone())];
    }

    public static async Task<int> ClearAsync(ServeRun run, CancellationToken ct)
    {
        var handle = await run.WaitForPidFileAsync();
        using var client = Client((int)handle.Port);
        using var request = new HttpRequestMessage(HttpMethod.Post, "/sessions/clear") { Content = new StringContent("{}") };
        request.Headers.Host = $"127.0.0.1:{(int)handle.Port}";
        request.Headers.Add("X-Dg-Owner-Token", OwnerOf(run));
        using var response = await client.SendAsync(request, ct);
        return (int)response.StatusCode;
    }

    public sealed record RawReply(int Status, IReadOnlyDictionary<string, string> Headers, byte[] Body)
    {
        public string Text => Encoding.UTF8.GetString(Body);
    }

    public static async Task<RawReply> RawAsync(ServeRun run, string requestHead, ReadOnlyMemory<byte> body, CancellationToken ct)
    {
        var handle = await run.WaitForPidFileAsync();
        using var client = new TcpClient();
        await client.ConnectAsync(IPAddress.Loopback, (int)handle.Port, ct);
        var stream = client.GetStream();
        await stream.WriteAsync(Encoding.Latin1.GetBytes($"{requestHead}\r\n\r\n"), ct);
        if (!body.IsEmpty)
            await stream.WriteAsync(body, ct);
        using var received = new MemoryStream();
        var chunk = new byte[8192];
        var split = -1;
        var length = 0;
        while (true)
        {
            var read = await stream.ReadAsync(chunk, ct);
            if (read == 0)
                break;
            received.Write(chunk, 0, read);
            var so = received.GetBuffer().AsSpan(0, (int)received.Length);
            if (split < 0 && so.IndexOf("\r\n\r\n"u8) is var found and >= 0)
            {
                split = found;
                length = ContentLengthOf(Encoding.Latin1.GetString(so[..split]));
            }
            if (split >= 0 && received.Length >= split + 4 + length)
                break;
        }
        var raw = received.ToArray();
        var lines = Encoding.Latin1.GetString(raw, 0, split).Split("\r\n");
        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var line in lines.Skip(1))
        {
            var colon = line.IndexOf(':', StringComparison.Ordinal);
            headers[line[..colon].Trim()] = line[(colon + 1)..].Trim();
        }
        return new RawReply(int.Parse(lines[0].Split(' ')[1], CultureInfo.InvariantCulture), headers, raw[(split + 4)..]);
    }

    private static int ContentLengthOf(string head)
    {
        foreach (var line in head.Split("\r\n").Skip(1))
        {
            if (line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase))
                return int.Parse(line["Content-Length:".Length..].Trim(), CultureInfo.InvariantCulture);
        }
        return 0;
    }

    public static void ShareHome(ServeRun first, Dictionary<string, string?> env)
    {
        foreach (var key in new[] { "HOME", "USERPROFILE", "DG_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR", "DG_PATH_FENCE", "DG_KEY_SOURCE" })
            env[key] = first.Env[key];
    }
}

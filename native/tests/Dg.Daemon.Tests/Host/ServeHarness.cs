using System.Text;
using System.Net;
using System.Net.Sockets;
using Dg.Core.Abstractions;
using Dg.Core.Output;
using Dg.Daemon;

namespace Dg.Daemon.Tests.Host;

public sealed class ServeHarness : IAsyncLifetime
{
    private static readonly TimeSpan ReadyTimeout = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan StopTimeout = TimeSpan.FromSeconds(15);

    private readonly CancellationTokenSource _stop = new();
    private Task<int>? _run;

    public string Root { get; } = Directory.CreateTempSubdirectory("dg-daemon-serve-").FullName;

    public int Port { get; } = FreePort();

    public Uri BaseUri => new($"http://127.0.0.1:{Port}");

    public string LoopbackAuthority => $"127.0.0.1:{Port}";

    public static int FreePort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }

    public static Dictionary<string, string?> Env(string root, int port, string? native) =>
        new(StringComparer.Ordinal)
        {
            ["HOME"] = Path.Combine(root, "home"),
            ["USERPROFILE"] = Path.Combine(root, "home"),
            ["DG_HOME"] = Path.Combine(root, "dg"),
            ["XDG_CONFIG_HOME"] = Path.Combine(root, "home", ".config"),
            ["XDG_DATA_HOME"] = Path.Combine(root, "home", ".local", "share"),
            ["XDG_STATE_HOME"] = Path.Combine(root, "home", ".local", "state"),
            ["XDG_CACHE_HOME"] = Path.Combine(root, "home", ".cache"),
            ["XDG_RUNTIME_DIR"] = Path.Combine(root, "run"),
            ["DG_PATH_FENCE"] = root,
            ["DG_KEY_SOURCE"] = "file",
            ["DG_DB_MIGRATE"] = "0",
            ["DG_PORT"] = port.ToString(System.Globalization.CultureInfo.InvariantCulture),
            ["DG_DAEMON_NATIVE"] = native,
        };

    public static ICommand ServeCommand(IReadOnlyDictionary<string, string?> env, Stream? error = null) =>
        new BareServe(
            Array.Find(
                DaemonCommands.Create(env, new OutputWriter(Stream.Null), new OutputWriter(error ?? Stream.Null), FakeCoreRunner.Stamping(env)),
                static command => command.Name == "daemon"
            ) ?? throw new InvalidOperationException("DaemonCommands.Create registered no `daemon` command")
        );

    private sealed class BareServe(ICommand daemon) : ICommand
    {
        public string Name => "daemon serve";

        public ValueTask<int> RunAsync(ReadOnlyMemory<string> args, CancellationToken ct) => daemon.RunAsync(new[] { "serve" }, ct);
    }

    public async ValueTask InitializeAsync()
    {
        foreach (var sub in new[] { "home", "dg", "run" })
            Directory.CreateDirectory(Path.Combine(Root, sub));
        _run = ServeCommand(Env(Root, Port, "1")).RunAsync(ReadOnlyMemory<string>.Empty, _stop.Token).AsTask();
        await WaitReadyAsync();
    }

    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync();
        if (_run is not null)
            await _run.WaitAsync(StopTimeout);
        _stop.Dispose();
        Directory.Delete(Root, recursive: true);
    }

    public HttpClient NewClient() => new() { BaseAddress = BaseUri, Timeout = TimeSpan.FromSeconds(10) };

    public HttpRequestMessage Get(string path, string? host = null, string? origin = null)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, path);
        if (host is not null)
            request.Headers.Host = host;
        if (origin is not null)
            request.Headers.TryAddWithoutValidation("Origin", origin);
        return request;
    }

    public async Task<string> RawExchangeAsync(string request, CancellationToken ct)
    {
        using var client = new TcpClient();
        await client.ConnectAsync(IPAddress.Loopback, Port, ct);
        var stream = client.GetStream();
        try
        {
            await stream.WriteAsync(System.Text.Encoding.Latin1.GetBytes(request), ct);
        }
        catch (IOException) { }
        var reply = new StringBuilder();
        var buffer = new byte[4096];
        try
        {
            int read;
            while ((read = await stream.ReadAsync(buffer, ct)) > 0)
                reply.Append(System.Text.Encoding.Latin1.GetString(buffer, 0, read));
        }
        catch (IOException) { }
        return reply.ToString();
    }

    private async Task WaitReadyAsync()
    {
        using var client = NewClient();
        var deadline = DateTime.UtcNow + ReadyTimeout;
        while (DateTime.UtcNow < deadline)
        {
            if (_run!.IsCompleted)
                throw new InvalidOperationException($"daemon serve returned {await _run} before it answered /healthz");
            try
            {
                using var response = await client.SendAsync(Get("/healthz", LoopbackAuthority));
                if (response.StatusCode == HttpStatusCode.OK)
                    return;
            }
            catch (HttpRequestException) { }
            await Task.Delay(50);
        }
        throw new TimeoutException("daemon serve did not answer /healthz with 200 in time");
    }
}

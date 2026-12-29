using System.Net;
using System.Net.Sockets;
using System.Text;
using Dg.Core.Abstractions;
using Dg.Core.Daemon;
using Dg.Core.Output;
using Dg.Core.Paths;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.Host;

namespace Dg.Daemon.Tests.Serve;

internal sealed class FakeShutdownSignals : IShutdownSignals
{
    private Action<string>? _handler;

    public string? RaiseOnSubscribe { get; init; }

    public IDisposable Subscribe(Action<string> onSignal)
    {
        _handler = onSignal;
        if (RaiseOnSubscribe is { } name)
            onSignal(name);
        return new Subscription(this);
    }

    public void Raise(string name) => _handler?.Invoke(name);

    private sealed class Subscription(FakeShutdownSignals owner) : IDisposable
    {
        public void Dispose() => owner._handler = null;
    }
}

internal sealed class ServeRun : IAsyncDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);
    private readonly MemoryStream _stderr = new();
    private readonly CancellationTokenSource _stop = new();
    private ServeOptions _options;

    public void UseStore(StoreSeams store) => _options = _options with { Store = store };

    public void UseKeychainRetryDelays(params TimeSpan[] delays) =>
        _options = _options with { KeychainRetryDelays = delays };

    public ServeRun(
        string? port = null,
        Func<bool>? isWsl = null,
        IHttpHost? host = null,
        Action<Dictionary<string, string?>>? tweak = null,
        bool start = true,
        ICoreRunner? runner = null,
        bool unfenced = false,
        string? signalOnSubscribe = null
    )
    {
        Signals = new FakeShutdownSignals { RaiseOnSubscribe = signalOnSubscribe };
        Port = int.TryParse(port, out var parsed) ? parsed : ServeHarness.FreePort();
        Env = ServeHarness.Env(Root, Port, "1");
        if (port is not null)
            Env["DG_PORT"] = port;
        if (unfenced)
            Env.Remove("DG_PATH_FENCE");
        tweak?.Invoke(Env);
        foreach (var sub in new[] { "home", "dg", "run" })
            Directory.CreateDirectory(Path.Combine(Root, sub));
        _options = new ServeOptions(Env, new OutputWriter(_stderr))
        {
            Signals = Signals,
            IsWsl = isWsl,
            Host = host,
            CoreRunner = runner ?? FakeCoreRunner.Stamping(Env),
            ActiveDaemonPath = ActiveDaemonPath,
        };
        if (start)
            Start();
    }

    public void Start() => Exit = DaemonServe.RunAsync(_options, _stop.Token).AsTask();

    public string Root { get; } = Directory.CreateTempSubdirectory("dg-daemon-serve-run-").FullName;

    public string ActiveDaemonPath => Path.Combine(Root, "active", "active-daemon.json");

    public int Port { get; }

    public Dictionary<string, string?> Env { get; }

    public FakeShutdownSignals Signals { get; }

    public Task<int> Exit { get; private set; } = Task.FromResult(-1);

    public string Stderr => Encoding.UTF8.GetString(_stderr.ToArray());

    public string PidPath => DgPaths.Resolve(DgPathSeams.Current(Env)).Value!.PidPath;

    public IEnumerable<string> LogLines()
    {
        var dir = DgPaths.Resolve(DgPathSeams.Current(Env)).Value!.LogDir;
        return Directory.Exists(dir)
            ? Directory.GetFiles(dir).SelectMany(SharedFile.ReadAllLines)
            : [];
    }

    public DaemonHandle? PidFileNow() => PidFile.Read(PidPath);

    public async Task<DaemonHandle> WaitForPidFileAsync()
    {
        using var cts = new CancellationTokenSource(Limit);
        while (true)
        {
            if (PidFileNow() is { } handle)
                return handle;
            if (Exit.IsCompleted)
                throw new InvalidOperationException($"serve exited {await Exit} before it wrote a pid file: {Stderr}");
            await Task.Delay(25, cts.Token);
        }
    }

    public async Task<int> SignalAndWaitAsync(string signal = "SIGTERM")
    {
        Signals.Raise(signal);
        return await Exit.WaitAsync(Limit);
    }

    public async ValueTask DisposeAsync()
    {
        if (!Exit.IsCompleted)
        {
            Signals.Raise("SIGTERM");
            await _stop.CancelAsync();
            try
            {
                await Exit.WaitAsync(Limit);
            }
            catch (Exception ex) when (ex is TimeoutException or OperationCanceledException) { }
        }
        _stop.Dispose();
        Directory.Delete(Root, recursive: true);
    }

    public async Task<string> GetAsync(string path)
    {
        using var client = new HttpClient { BaseAddress = new Uri($"http://127.0.0.1:{Port}"), Timeout = Limit };
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        request.Headers.Host = $"127.0.0.1:{Port}";
        using var response = await client.SendAsync(request);
        return await response.Content.ReadAsStringAsync();
    }
}

internal sealed class StubHealthz : IDisposable
{
    private readonly TcpListener _listener;
    private readonly CancellationTokenSource _stop = new();
    private readonly Task _loop;

    public StubHealthz(string instanceId)
    {
        _listener = new TcpListener(IPAddress.Loopback, 0);
        _listener.Start();
        Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        var body = $$"""{"daemon":"dg-daemon","protocolVersion":1,"instanceId":"{{instanceId}}","daemonId":"stub"}""";
        _loop = Task.Run(() => LoopAsync(body));
    }

    public int Port { get; }

    private async Task LoopAsync(string body)
    {
        var reply = Encoding.ASCII.GetBytes(
            $"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {body.Length}\r\nConnection: close\r\n\r\n{body}"
        );
        try
        {
            while (!_stop.IsCancellationRequested)
            {
                using var client = await _listener.AcceptTcpClientAsync(_stop.Token);
                var stream = client.GetStream();
                var buffer = new byte[2048];
                _ = await stream.ReadAsync(buffer, _stop.Token);
                await stream.WriteAsync(reply, _stop.Token);
            }
        }
        catch (Exception ex) when (ex is OperationCanceledException or IOException or SocketException or InvalidOperationException) { }
    }

    public void Dispose()
    {
        _stop.Cancel();
        _listener.Stop();
        _loop.Wait(TimeSpan.FromSeconds(5));
        _stop.Dispose();
    }
}

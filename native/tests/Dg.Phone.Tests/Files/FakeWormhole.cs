using System.Collections.Concurrent;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using Dg.Phone.Files;

namespace Dg.Phone.Tests.Files;

public enum FakeReceiveMode
{
    Ok,
    WrongName,
    WrongSize,
    Directory,
    Text,
    Symlink,
    TwoFiles,
    TwoFilesOver,
    Oversize,
    Corrupt,
    Hang,
}

internal sealed record FakeRun(
    IReadOnlyList<string> Args,
    string? Cwd,
    string Platform,
    string? Answer
);

internal sealed class FakeWormhole : IWormholeSpawner
{
    private readonly ConcurrentDictionary<string, (byte[] Data, string Name)> _rendezvous = new();
    private readonly ConcurrentQueue<FakeRun> _runs = new();
    private int _kills;
    private int _lateKills;

    public byte[] Binary { get; } = Encoding.UTF8.GetBytes("fake wormhole binary");

    public FakeReceiveMode Receive { get; set; }

    public bool SendHangs { get; set; }

    public int Downloads { get; private set; }

    public int Kills => Volatile.Read(ref _kills);

    public int KillDelayMs { get; set; }

    public int LateKills => Volatile.Read(ref _lateKills);

    public int LingerAfterWriteMs { get; set; }

    public Func<HttpResponseMessage>? Download { get; set; }

    public string Sha256 => Convert.ToHexStringLower(SHA256.HashData(Binary));

    public IReadOnlyList<FakeRun> Runs => [.. _runs];

    public WormholeOptions Options(WormholeLimits? limits = null) =>
        new()
        {
            Platform = "linux",
            Arch = "x64",
            Pins = new Dictionary<string, string> { ["wormhole-william-linux-amd64"] = Sha256 },
            Handler = () => new StubHandler(this),
            Spawner = this,
            Limits = limits ?? new WormholeLimits(10_000, 10_000, 20),
        };

    public void Offer(string code, byte[] data, string name) => _rendezvous[code] = (data, name);

    public bool HasOffer(string code) => _rendezvous.ContainsKey(code);

    public IWormholeChild Start(WormholeStart start) =>
        start.Args[0] == "send" ? new SendChild(this, start) : new ReceiveChild(this, start);

    private sealed class StubHandler(FakeWormhole owner) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken
        )
        {
            owner.Downloads++;
            return Task.FromResult(
                owner.Download?.Invoke()
                    ?? new HttpResponseMessage(HttpStatusCode.OK)
                    {
                        Content = new ByteArrayContent(owner.Binary),
                    }
            );
        }
    }

    private sealed class SendChild : IWormholeChild
    {
        private readonly TaskCompletionSource<int?> _exited = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public SendChild(FakeWormhole owner, WormholeStart start)
        {
            owner._runs.Enqueue(new FakeRun(start.Args, start.WorkingDirectory, start.Platform, null));
            if (owner.SendHangs)
                return;
            var code = start.Args[start.Args.ToList().IndexOf("--code") + 1];
            var file = start.Args[^1];
            owner.Offer(code, File.ReadAllBytes(file), Path.GetFileName(file));
            _exited.SetResult(0);
        }

        public Task<int?> ExitedAsync => _exited.Task;

        public void Pump(Action<string> onOutput) { }

        public void Write(string text) { }

        public void Kill() => _exited.TrySetResult(null);

        public void Dispose() { }
    }

    private sealed class ReceiveChild : IWormholeChild
    {
        private readonly FakeWormhole _owner;
        private readonly WormholeStart _start;
        private readonly TaskCompletionSource<int?> _exited = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly System.Threading.Channels.Channel<string> _stdin = System.Threading.Channels.Channel.CreateUnbounded<string>();
        private readonly CancellationTokenSource _killed = new();
        private string? _answer;
        private int _logged;
        private int _disposed;

        public ReceiveChild(FakeWormhole owner, WormholeStart start)
        {
            _owner = owner;
            _start = start;
        }

        public Task<int?> ExitedAsync => _exited.Task;

        public void Pump(Action<string> onOutput) => _ = Task.Run(() => ScriptAsync(onOutput));

        public void Write(string text) => _stdin.Writer.TryWrite(text);

        public void Kill()
        {
            Interlocked.Increment(ref _owner._kills);
            if (Volatile.Read(ref _disposed) == 1)
            {
                Interlocked.Increment(ref _owner._lateKills);
                return;
            }
            if (_owner.KillDelayMs > 0)
                Thread.Sleep(_owner.KillDelayMs);
            _killed.Cancel();
            Log();
            _exited.TrySetResult(null);
        }

        public void Dispose()
        {
            Volatile.Write(ref _disposed, 1);
            _killed.Dispose();
        }

        private void Log()
        {
            if (Interlocked.Exchange(ref _logged, 1) == 0)
                _owner._runs.Enqueue(new FakeRun(_start.Args, _start.WorkingDirectory, _start.Platform, _answer));
        }

        private async Task ScriptAsync(Action<string> onOutput)
        {
            try
            {
                onOutput("Enter receive wormhole code: ");
                var code = (await _stdin.Reader.ReadAsync(_killed.Token)).Trim();
                if (_owner.Receive == FakeReceiveMode.Hang)
                {
                    Log();
                    await Task.Delay(Timeout.Infinite, _killed.Token);
                }
                var (data, name) = await WaitForOfferAsync(code);
                var size = (long)data.Length;
                if (_owner.Receive == FakeReceiveMode.Text)
                {
                    onOutput(Encoding.Latin1.GetString(data) + "\n");
                    Log();
                    _exited.TrySetResult(0);
                    return;
                }
                if (_owner.Receive == FakeReceiveMode.WrongName)
                    name = "evil.png";
                if (_owner.Receive == FakeReceiveMode.WrongSize)
                    size += 5000;
                onOutput(
                    _owner.Receive == FakeReceiveMode.Directory
                        ? $"Receiving directory ({WormholePins.FormatBytes(size)}) into: {name}\n1 files, {WormholePins.FormatBytes(size)} (uncompressed)\nok? (y/N):"
                        : $"Receiving file ({WormholePins.FormatBytes(size)}) into: {name}\nok? (y/N):"
                );
                _answer = (await _stdin.Reader.ReadAsync(_killed.Token)).Trim();
                Log();
                if (_answer != "y")
                {
                    _exited.TrySetResult(1);
                    return;
                }
                await WriteOutputAsync(data, name);
                if (_owner.LingerAfterWriteMs > 0)
                    await Task.Delay(_owner.LingerAfterWriteMs, _killed.Token);
                _exited.TrySetResult(0);
            }
            catch (OperationCanceledException)
            {
                _exited.TrySetResult(null);
            }
        }

        private async Task<(byte[] Data, string Name)> WaitForOfferAsync(string code)
        {
            for (var waited = 0; waited < 20_000; waited += 20)
            {
                if (_owner._rendezvous.TryGetValue(code, out var offer))
                    return offer;
                await Task.Delay(20, _killed.Token);
            }
            throw new OperationCanceledException();
        }

        private async Task WriteOutputAsync(byte[] data, string name)
        {
            var output = Path.Join(_start.WorkingDirectory!, name);
            switch (_owner.Receive)
            {
                case FakeReceiveMode.Symlink:
                    var realName = $"real-{Guid.NewGuid():N}";
                    File.WriteAllBytes(Path.Join(_start.WorkingDirectory!, "..", realName), data);
                    File.CreateSymbolicLink(output, Path.Join("..", realName));
                    break;
                case FakeReceiveMode.TwoFiles or FakeReceiveMode.TwoFilesOver:
                    File.WriteAllBytes(output, data);
                    File.WriteAllText(output + ".extra", _owner.Receive == FakeReceiveMode.TwoFiles ? "" : "x");
                    break;
                case FakeReceiveMode.Corrupt:
                    var bad = (byte[])data.Clone();
                    bad[0] ^= 0xff;
                    File.WriteAllBytes(output, bad);
                    break;
                case FakeReceiveMode.Oversize:
                    await using (var stream = File.Create(output + ".tmp123"))
                        while (true)
                        {
                            await stream.WriteAsync(new byte[64 * 1024], _killed.Token);
                            await stream.FlushAsync(_killed.Token);
                            await Task.Delay(5, _killed.Token);
                        }
                default:
                    File.WriteAllBytes(output, data);
                    break;
            }
        }
    }
}

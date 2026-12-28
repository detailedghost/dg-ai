using System.Security.Cryptography;
using System.Text;
using Dg.Phone.Store;
using Dg.Phone.Vault;

namespace Dg.Phone.Files;

public static class FetchReason
{
    public const string ToolUnavailable = "tool unavailable";
    public const string Timeout = "timeout";
    public const string BadOffer = "bad offer";
    public const string TooLarge = "too large";
    public const string BadFile = "bad file";
    public const string NoTransfer = "no transfer";
    public const string RequestNotSent = "request not sent";
}

public enum SendOutcome
{
    Sent,
    Failed,
    Timeout,
}

public readonly record struct FileFetch(byte[]? Cipher, string? Reason)
{
    public bool Ok => Cipher is not null;

    public static FileFetch Fail(string reason) => new(null, reason);
}

public sealed record WormholeLimits(long ReceiveMs = 120_000, long SendMs = 90_000, long PollMs = 1000);

public sealed record WormholeOptions
{
    public Func<HttpMessageHandler>? Handler { get; init; }

    public IWormholeSpawner Spawner { get; init; } = ProcessWormholeSpawner.Instance;

    public string? Platform { get; init; }

    public string? Arch { get; init; }

    public IReadOnlyDictionary<string, string>? Pins { get; init; }

    public WormholeLimits Limits { get; init; } = new();
}

public sealed class WormholeException(string message) : Exception(message);

public sealed class WormholeClient(string phoneRoot, WormholeOptions? options = null)
{
    private const int MaxDownloadBytes = 20 * 1024 * 1024;
    private const int MaxRedirects = 5;
    private const int DownloadTimeoutMs = 120_000;
    private const int MaxOutputChars = 64 * 1024;
    private const string CodePrompt = "Enter receive wormhole code: ";
    private const string OfferEnd = "ok? (y/N):";

    private readonly WormholeOptions _options = options ?? new WormholeOptions();

    private string Platform => _options.Platform ?? WormholePins.HostPlatform();

    private string Arch => _options.Arch ?? WormholePins.HostArch();

    public async ValueTask<string> EnsureAsync(CancellationToken cancellationToken)
    {
        var asset =
            WormholePins.Asset(Platform, Arch)
            ?? throw new WormholeException($"wormhole is not available on {Platform}-{Arch}");
        var pin =
            (_options.Pins ?? WormholePins.Sha256).GetValueOrDefault(asset)
            ?? throw new WormholeException($"wormhole is not available on {Platform}-{Arch}");
        var dir = Path.GetFullPath(Path.Join(phoneRoot, WormholePins.ToolsDir));
        PrivateFile.EnsureDir(dir);
        var path = Path.Join(
            dir,
            asset.Replace("wormhole-william-", $"wormhole-william-{WormholePins.Version}-", StringComparison.Ordinal)
        );
        if (MatchesPin(path, pin))
            return path;
        File.Delete(path);
        await InstallAsync(path, $"{WormholePins.ReleaseUrl}{asset}", pin, cancellationToken);
        return path;
    }

    public async ValueTask<SendOutcome> SendAsync(
        string code,
        string file,
        CancellationToken cancellationToken
    )
    {
        string path;
        try
        {
            path = await EnsureAsync(cancellationToken);
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            return SendOutcome.Failed;
        }
        if (cancellationToken.IsCancellationRequested)
            return SendOutcome.Failed;
        using var child = _options.Spawner.Start(
            new WormholeStart(path, ["send", "--code", code, "--hide-progress", file], null, Platform)
        );
        child.Pump(static _ => { });
        var timedOut = false;
        void Stop()
        {
            timedOut = true;
            child.Kill();
        }
        await using var timer = new Timer(_ => Stop(), null, _options.Limits.SendMs, Timeout.Infinite);
        await using var registration = cancellationToken.Register(Stop);
        var exit = await child.ExitedAsync;
        if (timedOut)
            return SendOutcome.Timeout;
        return exit == 0 ? SendOutcome.Sent : SendOutcome.Failed;
    }

    public async ValueTask<FileFetch> ReceiveAsync(
        string code,
        string x,
        long size,
        CancellationToken cancellationToken
    )
    {
        string path;
        try
        {
            path = await EnsureAsync(cancellationToken);
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            return FileFetch.Fail(
                cancellationToken.IsCancellationRequested
                    ? FetchReason.Timeout
                    : FetchReason.ToolUnavailable
            );
        }
        if (cancellationToken.IsCancellationRequested)
            return FileFetch.Fail(FetchReason.Timeout);
        var limits = _options.Limits;
        var dir = Directory.CreateTempSubdirectory("dg-wormhole-").FullName;
        try
        {
            PrivateFile.EnsureDir(dir);
            return await ReceiveIntoAsync(path, dir, code, x, size, limits, cancellationToken);
        }
        finally
        {
            try
            {
                Directory.Delete(dir, recursive: true);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        }
    }

    private async ValueTask<FileFetch> ReceiveIntoAsync(
        string path,
        string dir,
        string code,
        string x,
        long size,
        WormholeLimits limits,
        CancellationToken cancellationToken
    )
    {
        var gate = new Lock();
        string? failure = null;
        var killed = false;
        var offered = false;
        var output = new StringBuilder();
        var expected =
            $"{CodePrompt}Receiving file ({WormholePins.FormatBytes(size)}) into: {x}\n{OfferEnd}";
        using var child = _options.Spawner.Start(
            new WormholeStart(path, ["receive", "--hide-progress"], dir, Platform)
        );

        void Fail(string reason)
        {
            bool first;
            lock (gate)
            {
                failure ??= reason;
                first = !killed;
                killed = true;
            }
            if (first)
                child.Kill();
        }

        void OnOutput(string chunk)
        {
            string? reply = null;
            string? tooBig = null;
            lock (gate)
            {
                output.Append(chunk);
                if (output.Length > MaxOutputChars)
                    tooBig = FetchReason.BadOffer;
                else if (!offered && output.ToString().EndsWith(OfferEnd, StringComparison.Ordinal))
                {
                    offered = true;
                    if (output.ToString() == expected)
                        reply = "y\n";
                    else
                    {
                        failure ??= FetchReason.BadOffer;
                        reply = "n\n";
                    }
                }
            }
            if (tooBig is not null)
                Fail(tooBig);
            else if (reply is not null)
                child.Write(reply);
        }

        child.Pump(OnOutput);
        child.Write($"{code}\n");
        await using var poll = new Timer(
            _ =>
            {
                if (Oversize(dir, size))
                    Fail(FetchReason.TooLarge);
            },
            null,
            limits.PollMs,
            limits.PollMs
        );
        await using var deadline = new Timer(
            _ => Fail(FetchReason.Timeout),
            null,
            limits.ReceiveMs,
            Timeout.Infinite
        );
        await using var registration = cancellationToken.Register(() => Fail(FetchReason.Timeout));
        await child.ExitedAsync;
        poll.Change(Timeout.Infinite, Timeout.Infinite);
        deadline.Change(Timeout.Infinite, Timeout.Infinite);
        lock (gate)
        {
            if (failure is not null)
                return FileFetch.Fail(failure);
            if (!offered)
                return FileFetch.Fail(FetchReason.NoTransfer);
        }
        if (ReceiveStorage.DirBytes(dir) > size)
            return FileFetch.Fail(FetchReason.TooLarge);
        return ReadReceived(dir, x, size);
    }

    internal static bool Oversize(string dir, long size)
    {
        try
        {
            return ReceiveStorage.DirBytes(dir) > size;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    private static FileFetch ReadReceived(string dir, string x, long size)
    {
        var names = Directory.GetFileSystemEntries(dir);
        if (names.Length != 1 || Path.GetFileName(names[0]) != x)
            return FileFetch.Fail(FetchReason.BadFile);
        var info = new FileInfo(names[0]);
        if (
            info.LinkTarget is not null
            || (info.Attributes & FileAttributes.Directory) != 0
            || info.Length != size
        )
            return FileFetch.Fail(FetchReason.BadFile);
        var cipher = File.ReadAllBytes(names[0]);
        return cipher.Length == size && Hash(cipher) == x
            ? new FileFetch(cipher, null)
            : FileFetch.Fail(FetchReason.BadFile);
    }

    private static string Hash(ReadOnlySpan<byte> bytes) =>
        Convert.ToHexStringLower(SHA256.HashData(bytes));

    private static bool MatchesPin(string path, string pin)
    {
        var info = new FileInfo(path);
        if (!info.Exists || !RegularFiles.Is(info))
            return false;
        using var stream = File.OpenRead(path);
        return Convert.ToHexStringLower(SHA256.HashData(stream)) == pin;
    }

    private async ValueTask<HttpResponseMessage> FollowAsync(
        HttpClient client,
        string url,
        CancellationToken cancellationToken
    )
    {
        var next = url;
        for (var hop = 0; hop <= MaxRedirects; hop++)
        {
            if (!next.StartsWith("https://", StringComparison.Ordinal))
                throw new WormholeException("wormhole download failed");
            var response = await client.SendAsync(
                new HttpRequestMessage(HttpMethod.Get, next),
                HttpCompletionOption.ResponseHeadersRead,
                cancellationToken
            );
            if ((int)response.StatusCode is >= 300 and < 400)
            {
                var location = response.Headers.Location;
                response.Dispose();
                next = new Uri(new Uri(next), location ?? throw new WormholeException("wormhole download failed")).ToString();
                continue;
            }
            if (response.IsSuccessStatusCode)
                return response;
            response.Dispose();
            throw new WormholeException("wormhole download failed");
        }
        throw new WormholeException("wormhole download failed");
    }

    private async ValueTask InstallAsync(
        string path,
        string url,
        string pin,
        CancellationToken cancellationToken
    )
    {
        using var client = new HttpClient(
            _options.Handler?.Invoke() ?? new SocketsHttpHandler { AllowAutoRedirect = false },
            disposeHandler: true
        )
        {
            Timeout = Timeout.InfiniteTimeSpan,
        };
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(DownloadTimeoutMs);
        using var response = await FollowAsync(client, url, timeout.Token);
        await using var body = await response.Content.ReadAsStreamAsync(timeout.Token);
        var part = $"{path}.{Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(8))}.part";
        try
        {
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            long total = 0;
            await using (var file = new FileStream(part, PrivateFile.Options(FileMode.CreateNew)))
            {
                var buffer = new byte[81920];
                int read;
                while ((read = await body.ReadAsync(buffer, timeout.Token)) > 0)
                {
                    total += read;
                    if (total > MaxDownloadBytes)
                        throw new WormholeException("wormhole download is larger than 20 MiB");
                    hash.AppendData(buffer.AsSpan(0, read));
                    await file.WriteAsync(buffer.AsMemory(0, read), timeout.Token);
                }
            }
            if (Convert.ToHexStringLower(hash.GetHashAndReset()) != pin)
                throw new WormholeException("wormhole download failed its hash check");
            if (!OperatingSystem.IsWindows())
                File.SetUnixFileMode(part, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            File.Move(part, path, overwrite: true);
        }
        catch
        {
            File.Delete(part);
            throw;
        }
    }
}

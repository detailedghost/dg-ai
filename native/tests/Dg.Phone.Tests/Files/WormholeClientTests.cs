using System.Net;
using System.Security.Cryptography;
using Dg.Phone.Files;

namespace Dg.Phone.Tests.Files;

public sealed class WormholeClientTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-wormhole-test-").FullName;
    private readonly FakeWormhole _fake = new();

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private WormholeClient Client(WormholeLimits? limits = null) => new(_root, _fake.Options(limits));

    private static (byte[] Cipher, string X) Payload(int size = 64)
    {
        var cipher = RandomNumberGenerator.GetBytes(size);
        return (cipher, Convert.ToHexStringLower(SHA256.HashData(cipher)));
    }

    private string BinaryPath => Path.Join(_root, "tools", "wormhole-william-1.0.8-linux-amd64");

    [Fact]
    public async Task EnsureAsync_FirstCall_DownloadsVerifiesAndMakesItExecutable()
    {
        var path = await Client().EnsureAsync(TestContext.Current.CancellationToken);

        Assert.Equal(BinaryPath, path);
        Assert.Equal(_fake.Binary, await File.ReadAllBytesAsync(path, TestContext.Current.CancellationToken));
        Assert.Equal(1, _fake.Downloads);
        if (!OperatingSystem.IsWindows())
            Assert.Equal(
                UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute,
                File.GetUnixFileMode(path)
            );
        Assert.Empty(Directory.GetFiles(Path.GetDirectoryName(path)!, "*.part"));
    }

    [Fact]
    public async Task EnsureAsync_SecondCall_RehashesAndDoesNotDownloadAgain()
    {
        await Client().EnsureAsync(TestContext.Current.CancellationToken);
        await Client().EnsureAsync(TestContext.Current.CancellationToken);

        Assert.Equal(1, _fake.Downloads);
    }

    [Fact]
    public async Task EnsureAsync_LargePinnedBinary_HashesItWithoutBufferingTheWholeFile()
    {
        var binary = RandomNumberGenerator.GetBytes(8 * 1024 * 1024);
        Directory.CreateDirectory(Path.GetDirectoryName(BinaryPath)!);
        await File.WriteAllBytesAsync(BinaryPath, binary, TestContext.Current.CancellationToken);
        var client = new WormholeClient(
            _root,
            _fake.Options() with
            {
                Pins = new Dictionary<string, string> { ["wormhole-william-linux-amd64"] = Convert.ToHexStringLower(SHA256.HashData(binary)) },
            }
        );

        var before = GC.GetAllocatedBytesForCurrentThread();
        var ensure = client.EnsureAsync(TestContext.Current.CancellationToken);
        var allocated = GC.GetAllocatedBytesForCurrentThread() - before;
        await ensure;

        Assert.True(allocated < 1024 * 1024, $"allocated {allocated} bytes");
        Assert.Equal(0, _fake.Downloads);
    }

    [Fact]
    public async Task EnsureAsync_TamperedBinary_IsReplacedByAFreshDownload()
    {
        await Client().EnsureAsync(TestContext.Current.CancellationToken);
        await File.WriteAllTextAsync(BinaryPath, "tampered", TestContext.Current.CancellationToken);

        await Client().EnsureAsync(TestContext.Current.CancellationToken);

        Assert.Equal(_fake.Binary, await File.ReadAllBytesAsync(BinaryPath, TestContext.Current.CancellationToken));
        Assert.Equal(2, _fake.Downloads);
    }

    [Fact]
    public async Task EnsureAsync_PinnedPathIsAFifo_ReplacesItWithoutReadingIt()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs mkfifo");
        Directory.CreateDirectory(Path.Join(_root, "tools"));
        Fifo.Make(BinaryPath);

        var path = await Task
            .Run(() => Client().EnsureAsync(TestContext.Current.CancellationToken).AsTask())
            .WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal(_fake.Binary, await File.ReadAllBytesAsync(path, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task EnsureAsync_DownloadFailsItsPin_ThrowsAndLeavesNothing()
    {
        _fake.Download = static () =>
            new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent([1, 2, 3]) };

        var error = await Assert.ThrowsAsync<WormholeException>(async () =>
            await Client().EnsureAsync(TestContext.Current.CancellationToken)
        );

        Assert.Equal("wormhole download failed its hash check", error.Message);
        Assert.Empty(Directory.GetFiles(Path.Join(_root, "tools")));
    }

    [Fact]
    public async Task EnsureAsync_DownloadOverTwentyMebibytes_Throws()
    {
        _fake.Download = static () =>
            new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new ByteArrayContent(new byte[(20 * 1024 * 1024) + 1]),
            };

        var error = await Assert.ThrowsAsync<WormholeException>(async () =>
            await Client().EnsureAsync(TestContext.Current.CancellationToken)
        );

        Assert.Equal("wormhole download is larger than 20 MiB", error.Message);
        Assert.Empty(Directory.GetFiles(Path.Join(_root, "tools")));
    }

    [Fact]
    public async Task EnsureAsync_HttpErrorStatus_Throws()
    {
        _fake.Download = static () => new HttpResponseMessage(HttpStatusCode.NotFound);

        await Assert.ThrowsAsync<WormholeException>(async () =>
            await Client().EnsureAsync(TestContext.Current.CancellationToken)
        );
    }

    [Fact]
    public async Task EnsureAsync_RedirectToHttp_Throws()
    {
        _fake.Download = static () =>
        {
            var response = new HttpResponseMessage(HttpStatusCode.Found);
            response.Headers.Location = new Uri("http://example.com/x");
            return response;
        };

        await Assert.ThrowsAsync<WormholeException>(async () =>
            await Client().EnsureAsync(TestContext.Current.CancellationToken)
        );
    }

    [Fact]
    public async Task EnsureAsync_RedirectLoop_StopsAfterFiveHops()
    {
        _fake.Download = static () =>
        {
            var response = new HttpResponseMessage(HttpStatusCode.Found);
            response.Headers.Location = new Uri("https://example.com/again");
            return response;
        };

        await Assert.ThrowsAsync<WormholeException>(async () =>
            await Client().EnsureAsync(TestContext.Current.CancellationToken)
        );

        Assert.Equal(6, _fake.Downloads);
    }

    [Fact]
    public async Task EnsureAsync_SingleHttpsRedirect_IsFollowed()
    {
        var calls = 0;
        _fake.Download = () =>
        {
            if (++calls > 1)
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(_fake.Binary) };
            var response = new HttpResponseMessage(HttpStatusCode.Found);
            response.Headers.Location = new Uri("/cdn/asset", UriKind.Relative);
            return response;
        };

        await Client().EnsureAsync(TestContext.Current.CancellationToken);

        Assert.Equal(2, _fake.Downloads);
    }

    [Fact]
    public async Task EnsureAsync_UnsupportedPlatform_Throws()
    {
        var client = new WormholeClient(_root, _fake.Options() with { Platform = "freebsd", Arch = "x64" });

        var error = await Assert.ThrowsAsync<WormholeException>(async () =>
            await client.EnsureAsync(TestContext.Current.CancellationToken)
        );

        Assert.Equal("wormhole is not available on freebsd-x64", error.Message);
    }

    [Fact]
    public async Task ReceiveAsync_MatchingOffer_ReturnsTheVerifiedCipher()
    {
        var (cipher, x) = Payload();
        _fake.Offer("1-abc", cipher, x);

        var result = await Client().ReceiveAsync("1-abc", x, cipher.Length, TestContext.Current.CancellationToken);

        Assert.True(result.Ok);
        Assert.Equal(cipher, result.Cipher);
        var run = Assert.Single(_fake.Runs);
        Assert.Equal(["receive", "--hide-progress"], run.Args);
        Assert.Equal("y", run.Answer);
        Assert.False(Directory.Exists(run.Cwd));
    }

    [Theory]
    [InlineData(FakeReceiveMode.WrongName, FetchReason.BadOffer, "n")]
    [InlineData(FakeReceiveMode.WrongSize, FetchReason.BadOffer, "n")]
    [InlineData(FakeReceiveMode.Directory, FetchReason.BadOffer, "n")]
    [InlineData(FakeReceiveMode.Text, FetchReason.NoTransfer, null)]
    [InlineData(FakeReceiveMode.Symlink, FetchReason.BadFile, "y")]
    [InlineData(FakeReceiveMode.TwoFiles, FetchReason.BadFile, "y")]
    [InlineData(FakeReceiveMode.TwoFilesOver, FetchReason.TooLarge, "y")]
    [InlineData(FakeReceiveMode.Corrupt, FetchReason.BadFile, "y")]
    public async Task ReceiveAsync_MisbehavingSender_IsRefusedWithAFixedReason(
        FakeReceiveMode mode,
        string reason,
        string? answer
    )
    {
        _fake.Receive = mode;
        var (cipher, x) = Payload();
        _fake.Offer("1-abc", cipher, x);

        var result = await Client().ReceiveAsync("1-abc", x, cipher.Length, TestContext.Current.CancellationToken);

        Assert.False(result.Ok);
        Assert.Equal(reason, result.Reason);
        Assert.Equal(answer, Assert.Single(_fake.Runs).Answer);
    }

    [Fact]
    public async Task ReceiveAsync_OversizeSeenOnEveryPoll_KillsTheChildOnce()
    {
        _fake.Receive = FakeReceiveMode.TwoFilesOver;
        _fake.KillDelayMs = 100;
        _fake.LingerAfterWriteMs = 2_000;
        var (cipher, x) = Payload();
        _fake.Offer("1-abc", cipher, x);

        var result = await Client(new WormholeLimits(10_000, 10_000, 1)).ReceiveAsync("1-abc", x, cipher.Length, TestContext.Current.CancellationToken);

        Assert.Equal(FetchReason.TooLarge, result.Reason);
        Assert.Equal(1, _fake.Kills);
        Assert.Equal(0, _fake.LateKills);
    }

    [Fact]
    public async Task ReceiveAsync_SenderKeepsWriting_IsKilledAsTooLarge()
    {
        _fake.Receive = FakeReceiveMode.Oversize;
        var (cipher, x) = Payload();
        _fake.Offer("1-abc", cipher, x);

        var result = await Client().ReceiveAsync("1-abc", x, cipher.Length, TestContext.Current.CancellationToken);

        Assert.Equal(FetchReason.TooLarge, result.Reason);
    }

    [Fact]
    public async Task ReceiveAsync_NoPromptAnswer_TimesOutAtTheDeadline()
    {
        _fake.Receive = FakeReceiveMode.Hang;
        var (cipher, x) = Payload();

        var result = await Client(new WormholeLimits(200, 10_000, 20)).ReceiveAsync("1-abc", x, cipher.Length, TestContext.Current.CancellationToken);

        Assert.Equal(FetchReason.Timeout, result.Reason);
    }

    [Fact]
    public async Task ReceiveAsync_CallerCancels_ReportsTimeout()
    {
        _fake.Receive = FakeReceiveMode.Hang;
        var (cipher, x) = Payload();
        using var source = new CancellationTokenSource();

        var pending = Client().ReceiveAsync("1-abc", x, cipher.Length, source.Token).AsTask();
        await Task.Delay(100, TestContext.Current.CancellationToken);
        await source.CancelAsync();

        Assert.Equal(FetchReason.Timeout, (await pending).Reason);
    }

    [Fact]
    public async Task ReceiveAsync_AlreadyCanceled_DoesNotStartAProcess()
    {
        using var source = new CancellationTokenSource();
        await source.CancelAsync();

        var result = await Client().ReceiveAsync("1-abc", new string('a', 64), 64, source.Token);

        Assert.Equal(FetchReason.Timeout, result.Reason);
        Assert.Empty(_fake.Runs);
    }

    [Fact]
    public async Task ReceiveAsync_ToolCannotBeDownloaded_ReportsToolUnavailable()
    {
        _fake.Download = static () => new HttpResponseMessage(HttpStatusCode.InternalServerError);

        var result = await Client().ReceiveAsync("1-abc", new string('a', 64), 64, TestContext.Current.CancellationToken);

        Assert.Equal(FetchReason.ToolUnavailable, result.Reason);
    }

    [Fact]
    public async Task SendAsync_ExitZero_IsSentWithTheDocumentedArguments()
    {
        var file = Path.Join(_root, "payload");
        await File.WriteAllBytesAsync(file, [1, 2, 3], TestContext.Current.CancellationToken);

        var outcome = await Client().SendAsync("1-abc", file, TestContext.Current.CancellationToken);

        Assert.Equal(SendOutcome.Sent, outcome);
        Assert.Equal(["send", "--code", "1-abc", "--hide-progress", file], Assert.Single(_fake.Runs).Args);
    }

    [Fact]
    public async Task SendAsync_NeverExits_TimesOut()
    {
        _fake.SendHangs = true;

        var outcome = await Client(new WormholeLimits(10_000, 200, 20)).SendAsync("1-abc", "x", TestContext.Current.CancellationToken);

        Assert.Equal(SendOutcome.Timeout, outcome);
    }

    [Fact]
    public async Task SendAsync_ToolUnavailable_Fails()
    {
        _fake.Download = static () => new HttpResponseMessage(HttpStatusCode.InternalServerError);

        Assert.Equal(SendOutcome.Failed, await Client().SendAsync("1-abc", "x", TestContext.Current.CancellationToken));
        Assert.Empty(_fake.Runs);
    }

    [Fact]
    public async Task SendAsync_CallerCancels_KillsTheChildAndReportsTimeout()
    {
        _fake.SendHangs = true;
        using var source = new CancellationTokenSource();

        var pending = Client().SendAsync("1-abc", "x", source.Token).AsTask();
        await Task.Delay(100, TestContext.Current.CancellationToken);
        await source.CancelAsync();

        Assert.Equal(SendOutcome.Timeout, await pending);
    }

    [Fact]
    public async Task ReceiveAsync_BinaryCannotBeExecuted_ReportsNoTransferLikeBun()
    {
        var (cipher, x) = Payload();
        var client = new WormholeClient(_root, _fake.Options() with { Spawner = ProcessWormholeSpawner.Instance });

        var result = await client.ReceiveAsync("1-abc", x, cipher.Length, TestContext.Current.CancellationToken);

        Assert.False(result.Ok);
        Assert.Equal(FetchReason.NoTransfer, result.Reason);
    }

    [Fact]
    public async Task SendAsync_BinaryCannotBeExecuted_Fails()
    {
        var client = new WormholeClient(_root, _fake.Options() with { Spawner = ProcessWormholeSpawner.Instance });

        var outcome = await client.SendAsync("1-abc", "x", TestContext.Current.CancellationToken);

        Assert.Equal(SendOutcome.Failed, outcome);
    }

    [Fact]
    public void Oversize_DirectoryAlreadyRemoved_IsFalseInsteadOfThrowing()
    {
        var gone = Path.Join(_root, "gone");

        Assert.False(WormholeClient.Oversize(gone, 1));
    }

    [Fact]
    public async Task Oversize_EntriesAgainstTheLimit_ComparesTheirBytes()
    {
        var dir = Directory.CreateDirectory(Path.Join(_root, "inbox")).FullName;
        await File.WriteAllBytesAsync(Path.Join(dir, "chunk"), new byte[10], TestContext.Current.CancellationToken);

        Assert.True(WormholeClient.Oversize(dir, 9));
        Assert.False(WormholeClient.Oversize(dir, 10));
    }
}

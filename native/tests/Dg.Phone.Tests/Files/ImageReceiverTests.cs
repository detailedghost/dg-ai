using Dg.Phone.Files;
using Dg.Phone.Tests.Vault;
using Dg.Phone.Vault;

namespace Dg.Phone.Tests.Files;

public sealed class ImageReceiverTests : IDisposable
{
    private readonly FilesRig _rig = new();

    public void Dispose() => _rig.Dispose();

    private static string FileJson(SealedImage image) =>
        $$"""{"sha256":"{{image.Ox}}","type":"image/png","size":{{image.Plain.Length}}}""";

    private async Task RunAsync(ImageReceiver receiver)
    {
        receiver.Wake();
        await receiver.SettleAsync();
    }

    [Fact]
    public async Task Wake_DueFetch_StoresTheImageAndFinishesTheRow()
    {
        var image = FilesRig.Image();
        _rig.Pending("m1", image);
        _rig.PeerAnswersWith(image);
        var finished = 0;
        using var receiver = _rig.Receiver(() => finished++);

        await RunAsync(receiver);

        var row = _rig.Row("m1");
        Assert.Equal("[image]", row.Text);
        Assert.Equal(FileJson(image), row.File);
        Assert.Empty(_rig.Db.ImageFetches());
        Assert.Equal(1, finished);
        var stored = Path.Join(_rig.Root, "files", $"{image.Ox}.png");
        Assert.Equal(image.Plain, await File.ReadAllBytesAsync(stored, TestContext.Current.CancellationToken));
        if (!OperatingSystem.IsWindows())
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(stored));
    }

    [Fact]
    public async Task Wake_RequestNotSent_RetriesWithDoublingWaits()
    {
        var image = FilesRig.Image();
        _rig.Pending("m1", image);
        _rig.Pool.Ack = static (_, _) => ValueTask.FromResult(new Dg.Phone.Relay.PublishAck(false, "blocked"));
        using var receiver = _rig.Receiver();

        await RunAsync(receiver);
        var first = _rig.Db.ImageFetches().Single();
        _rig.Time.Advance(TimeSpan.FromSeconds(60));
        await receiver.SettleAsync();
        var second = _rig.Db.ImageFetches().Single();
        _rig.Time.Advance(TimeSpan.FromSeconds(120));
        await receiver.SettleAsync();
        var third = _rig.Db.ImageFetches().Single();

        Assert.Equal((1L, FilesRig.Start + 60), (first.Attempts, first.NextAt));
        Assert.Equal((2L, FilesRig.Start + 60 + 120), (second.Attempts, second.NextAt));
        Assert.Equal((3L, FilesRig.Start + 60 + 120 + 240), (third.Attempts, third.NextAt));
    }

    [Fact]
    public async Task Wake_WormholeCannotBeExecuted_DefersTheFetchInsteadOfFailingIt()
    {
        var image = FilesRig.Image();
        _rig.Pending("m1", image);
        _rig.Wormhole = new WormholeClient(
            _rig.Root,
            _rig.Fake.Options() with { Spawner = ProcessWormholeSpawner.Instance }
        );
        using var receiver = _rig.Receiver();

        await RunAsync(receiver);

        var row = Assert.Single(_rig.Db.ImageFetches());
        Assert.Equal((1L, FilesRig.Start + 60), (row.Attempts, row.NextAt));
        Assert.Equal("[image pending]", _rig.Row("m1").Text);
    }

    [Fact]
    public async Task Wake_NextRetryWouldPassTheDeadline_StoresSenderOffline()
    {
        var image = FilesRig.Image();
        _rig.Pending("m1", image, deadline: FilesRig.Start + 60);
        _rig.Pool.Ack = static (_, _) => ValueTask.FromResult(new Dg.Phone.Relay.PublishAck(false, "blocked"));
        using var receiver = _rig.Receiver();

        await RunAsync(receiver);

        Assert.Equal("[image unavailable: sender offline]", _rig.Row("m1").Text);
        Assert.Empty(_rig.Db.ImageFetches());
    }

    [Fact]
    public async Task Wake_DeadlineAlreadyPassed_StoresSenderOfflineWithoutARequest()
    {
        var image = FilesRig.Image();
        _rig.Pending("m1", image, deadline: FilesRig.Start);
        using var receiver = _rig.Receiver();

        await RunAsync(receiver);

        Assert.Equal("[image unavailable: sender offline]", _rig.Row("m1").Text);
        Assert.Empty(_rig.Pool.Events);
    }

    [Fact]
    public async Task Wake_TamperedCipher_StoresFetchFailedAndWritesNoFile()
    {
        var image = FilesRig.Image();
        var tampered = image with { Cipher = [.. image.Cipher[..^1], (byte)(image.Cipher[^1] ^ 1)] };
        _rig.Pending("m1", image);
        _rig.PeerAnswersWith(tampered with { X = image.X });
        using var receiver = _rig.Receiver();

        await RunAsync(receiver);

        Assert.Equal("[image unavailable: fetch failed]", _rig.Row("m1").Text);
        Assert.Empty(Directory.GetFileSystemEntries(Path.Join(_rig.Root, "files")));
    }

    [Fact]
    public async Task Wake_OffersASizeOverTheCap_StoresTooLargeWithoutARequest()
    {
        var image = FilesRig.Image();
        _rig.Db.AddMessage(new Dg.Phone.Store.MessageWrite("m1", "in", FilesRig.Start, _rig.Peer.Npub, _rig.Peer.Npub, "[image pending]", 0));
        _rig.Db.AddImageFetch(
            new Dg.Phone.Store.ImageFetchWrite("m1", _rig.Peer.Pub, "default", image.X, image.Ox, FileRequester.MaxCipherBytes + 1, image.Key, image.Nonce, FilesRig.Start, FilesRig.Start + 1000)
        );
        using var receiver = _rig.Receiver();

        await RunAsync(receiver);

        Assert.Equal("[image unavailable: too large]", _rig.Row("m1").Text);
        Assert.Empty(_rig.Pool.Events);
    }

    [Fact]
    public async Task Wake_StoredCopyWithTheSameHash_FetchesNothing()
    {
        var image = FilesRig.Image();
        _rig.Db.AddMessage(
            new Dg.Phone.Store.MessageWrite("old", "in", FilesRig.Start, _rig.Peer.Npub, _rig.Peer.Npub, "[image]", 0, File: FileJson(image))
        );
        _rig.Pending("m1", image);
        var dir = Directory.CreateDirectory(Path.Join(_rig.Root, "files")).FullName;
        await File.WriteAllBytesAsync(Path.Join(dir, $"{image.Ox}.png"), image.Plain, TestContext.Current.CancellationToken);
        using var receiver = _rig.Receiver();

        await RunAsync(receiver);

        Assert.Equal("[image]", _rig.Row("m1").Text);
        Assert.Equal(FileJson(image), _rig.Row("m1").File);
        Assert.Empty(_rig.Pool.Events);
    }

    [Fact]
    public async Task Wake_StoredCopyIsAFifo_IsNotReportedAsAStoredImage()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs mkfifo");
        var image = FilesRig.Image();
        _rig.Db.AddMessage(
            new Dg.Phone.Store.MessageWrite("old", "in", FilesRig.Start, _rig.Peer.Npub, _rig.Peer.Npub, "[image]", 0, File: FileJson(image))
        );
        _rig.Pending("m1", image);
        _rig.Pool.Ack = static (_, _) => ValueTask.FromResult(new Dg.Phone.Relay.PublishAck(false, "blocked"));
        var dir = Directory.CreateDirectory(Path.Join(_rig.Root, "files")).FullName;
        Fifo.Make(Path.Join(dir, $"{image.Ox}.png"));
        using var receiver = _rig.Receiver();

        await RunAsync(receiver);

        Assert.Equal("[image pending]", _rig.Row("m1").Text);
        Assert.Equal(1, Assert.Single(_rig.Db.ImageFetches()).Attempts);
    }

    [Fact]
    public async Task Wake_FilesDirectoryOverTheCap_StoresStorageFullWithoutARequest()
    {
        var image = FilesRig.Image();
        _rig.Pending("m1", image);
        Directory.CreateDirectory(Path.Join(_rig.Root, "files"));
        await using (var big = new FileStream(Path.Join(_rig.Root, "files", "big"), FileMode.Create))
            big.SetLength(ReceiveStorage.FilesByteCap);
        using var receiver = _rig.Receiver();

        await RunAsync(receiver);

        Assert.Equal("[image unavailable: storage full]", _rig.Row("m1").Text);
        Assert.Empty(_rig.Pool.Events);
    }

    [Fact]
    public async Task Wake_MoreThanTheDailyCapFromOneSender_StoresDailyLimit()
    {
        var image = FilesRig.Image();
        _rig.Pool.Ack = static (_, _) => ValueTask.FromResult(new Dg.Phone.Relay.PublishAck(false, "blocked"));
        for (var i = 0; i < FileRequestHandler.DailyRequestCap + 1; i++)
            _rig.Pending($"m{i:00}", image with { X = $"{i:x64}" });
        using var receiver = _rig.Receiver();

        await RunAsync(receiver);

        Assert.Equal("[image unavailable: daily limit]", _rig.Row($"m{FileRequestHandler.DailyRequestCap:00}").Text);
        Assert.Equal(FileRequestHandler.DailyRequestCap, _rig.Db.ImageFetches().Count);
    }

    [Fact]
    public async Task Wake_KeyForTheRowIsMissing_DefersAsRequestNotSent()
    {
        var image = FilesRig.Image();
        _rig.Pending("m1", image);
        using var receiver = new ImageReceiver(
            new ImageReceiverOptions
            {
                Db = _rig.Db,
                PhoneRoot = _rig.Root,
                Requester = new FileRequester(_rig.Pool, _rig.Wormhole, _rig.Time),
                Time = _rig.Time,
                Keys = static () => [],
                OnFinish = static () => { },
            }
        );

        await RunAsync(receiver);

        Assert.Equal(1, _rig.Db.ImageFetches().Single().Attempts);
        Assert.Empty(_rig.Pool.Events);
    }

    [Fact]
    public async Task Stop_WhileTheTransferRuns_KeepsTheFetchForTheNextStart()
    {
        var image = FilesRig.Image();
        _rig.Fake.Receive = FakeReceiveMode.Hang;
        _rig.Pending("m1", image);
        using var receiver = _rig.Receiver();

        receiver.Wake();
        await FilesRig.WaitUntilAsync(() => _rig.Pool.Events.Count == 1);
        receiver.Stop();
        await receiver.SettleAsync();

        Assert.Single(_rig.Db.ImageFetches());
        Assert.Equal("[image pending]", _rig.Row("m1").Text);
    }

    [Fact]
    public async Task Wake_PhiImage_SealsIntoTheVaultAndLeavesNoPlainFile()
    {
        var image = FilesRig.Image();
        var vault = new FakeVault();
        var cache = new VaultKeyCache(new DaemonVaultKeys(vault, vault, _rig.Root), _rig.Time);
        _rig.Pending("m1", image, phi: true);
        _rig.PeerAnswersWith(image);
        using var receiver = _rig.Receiver(vault: cache);

        await RunAsync(receiver);

        var row = _rig.Row("m1");
        Assert.StartsWith("[PHI: vault item alice-", row.Text);
        Assert.EndsWith(" from +alice]", row.Text);
        Assert.Null(row.File);
        Assert.Single(Directory.GetFiles(Path.Join(_rig.Root, "vault")));
        Assert.False(File.Exists(Path.Join(_rig.Root, "files", $"{image.Ox}.png")));
    }

    [Fact]
    public async Task Wake_PhiImageWithNoVaultKey_DefersAndWritesNoFile()
    {
        var image = FilesRig.Image();
        var vault = new FakeVault();
        var cache = new VaultKeyCache(new DaemonVaultKeys(vault, null, _rig.Root), _rig.Time);
        _rig.Pending("m1", image, phi: true);
        _rig.PeerAnswersWith(image);
        using var receiver = _rig.Receiver(vault: cache);

        await RunAsync(receiver);

        Assert.Equal(1, _rig.Db.ImageFetches().Single().Attempts);
        Assert.Equal("[image pending]", _rig.Row("m1").Text);
        Assert.False(Directory.Exists(Path.Join(_rig.Root, "vault")));
        Assert.False(File.Exists(Path.Join(_rig.Root, "files", $"{image.Ox}.png")));
    }

    [Fact]
    public async Task Wake_PhiImageNeverReusesAPlainCopy()
    {
        var image = FilesRig.Image();
        _rig.Db.AddMessage(
            new Dg.Phone.Store.MessageWrite("old", "in", FilesRig.Start, _rig.Peer.Npub, _rig.Peer.Npub, "[image]", 0, File: FileJson(image), Phi: true)
        );
        _rig.Pending("m1", image, phi: true);
        var dir = Directory.CreateDirectory(Path.Join(_rig.Root, "files")).FullName;
        await File.WriteAllBytesAsync(Path.Join(dir, $"{image.Ox}.png"), image.Plain, TestContext.Current.CancellationToken);
        _rig.PeerAnswersWith(image);
        using var receiver = _rig.Receiver();

        await RunAsync(receiver);

        Assert.Single(_rig.Pool.Events);
    }
}

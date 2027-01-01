using System.Text;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Assets;

[Collection(AllocationProbeCollection.Name)]
public sealed class AssetRoutesTests
{
    private const string NoSniffName = "X-Content-Type-Options";
    private const string TooLarge = "refused: asset exceeds CHAT_MAX_ASSET_BYTES";

    private static int Cap => RepoPaths.ChatConstant("CHAT_MAX_ASSET_BYTES");

    private static void AssertReply(RawReply reply, int status, string text)
    {
        Assert.Equal(status, reply.Status);
        Assert.Equal(text, reply.Text);
        Assert.Equal("nosniff", reply.Header(NoSniffName));
    }

    [Fact]
    public async Task UploadThenGet_ReturnsTheSameBytesAndTheTypeOfTheFilename()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();

        var id = await rig.UploadAsync(session, "picture.png", AssetRig.Png);
        var got = await rig.GetAsync(session, id);

        Assert.True(SessionRig.IsUuid(id), id);
        Assert.Equal(200, got.Status);
        Assert.Equal(AssetRig.Png, got.Body);
        Assert.Equal("image/png", got.Header("Content-Type"));
        Assert.Equal("inline", got.Header("Content-Disposition"));
        Assert.Equal("nosniff", got.Header(NoSniffName));
    }

    [Fact]
    public async Task Upload_IgnoresAMisleadingClientContentType()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var headers = rig.Credentials(session, "notes.bin");
        headers["Content-Type"] = "image/png";

        var upload = await rig.SendAsync("POST", "/assets", headers, [1, 2, 3]);
        var id = System.Text.Json.JsonDocument.Parse(upload.Body).RootElement.GetProperty("assetId").GetString()!;
        var got = await rig.GetAsync(session, id);

        Assert.Equal("application/octet-stream", got.Header("Content-Type"));
        Assert.StartsWith("attachment;", got.Header("Content-Disposition"), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Upload_OverTheCap_Answers413WithTheBunText()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();

        var reply = await rig.SendAsync("POST", "/assets", rig.Credentials(session, "big.bin"), new byte[Cap + 1]);

        AssertReply(reply, 413, TooLarge);
    }

    [Fact]
    public async Task Upload_OfAChunkedBodyOverTheCap_Answers413WithTheBunText()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();

        var reply = await rig.SendAsync("POST", "/assets", rig.Credentials(session, "huge.bin"), new byte[Cap + 1024], chunkBytes: 64 * 1024);

        AssertReply(reply, 413, TooLarge);
    }

    [Fact]
    public async Task Upload_OfAChunkedBody_ReassemblesItByteForByte()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var bytes = new byte[(3 * 1024 * 1024) + 17];
        new Random(7).NextBytes(bytes);

        var upload = await rig.SendAsync("POST", "/assets", rig.Credentials(session, "streamed.bin"), bytes, chunkBytes: 64 * 1024);
        var id = System.Text.Json.JsonDocument.Parse(upload.Body).RootElement.GetProperty("assetId").GetString()!;
        var got = await rig.GetAsync(session, id);

        Assert.Equal(200, upload.Status);
        Assert.Equal(200, got.Status);
        Assert.True(bytes.AsSpan().SequenceEqual(got.Body));
    }

    [Fact]
    public async Task Upload_OfAMalformedChunkedBody_Answers400AndStoresNothing()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var folder = Path.Combine(rig.DefaultRoot, session.Id);

        var reply = await rig.RawAsync("POST", "/assets", rig.Credentials(session, "bad.bin"), "Transfer-Encoding: chunked", "zz\r\nabc\r\n0\r\n\r\n");

        Assert.Equal(400, reply.Status);
        Assert.Equal("malformed chunked body", reply.Text);
        Assert.False(Directory.Exists(folder) && Directory.EnumerateFiles(folder).Any());
    }

    [Fact]
    public async Task Upload_OfTwentyFiveMebibytes_RoundTripsAndStoresIvTagCiphertextWithoutBufferingTwice()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var bytes = new byte[25 * 1024 * 1024];
        new Random(14).NextBytes(bytes);

        var before = GC.GetTotalAllocatedBytes(precise: true);
        var id = await rig.UploadAsync(session, "large.bin", bytes);
        var allocated = GC.GetTotalAllocatedBytes(precise: true) - before;
        var got = await rig.GetAsync(session, id);
        var staged = new FileInfo(rig.StagedPath(session, id));

        Assert.Equal(200, got.Status);
        Assert.True(bytes.AsSpan().SequenceEqual(got.Body));
        Assert.Equal(DaemonDb.AssetHeaderBytes + bytes.Length, staged.Length);
        Assert.False(File.ReadAllBytes(staged.FullName).AsSpan(DaemonDb.AssetHeaderBytes).SequenceEqual(bytes));
        Assert.True(allocated < (2L * bytes.Length) + (4L * 1024 * 1024), $"allocated {allocated} bytes for a {bytes.Length} byte upload");
        Console.Error.WriteLine($"asset upload rss {Environment.WorkingSet} allocated {allocated}");
    }

    [Fact]
    public async Task Upload_OfASmallBody_StoresIvTagCiphertextOfTheExpectedLengthAndServesTheSameBytes()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();

        var id = await rig.UploadAsync(session, "picture.png", AssetRig.Png);
        var got = await rig.GetAsync(session, id);
        var onDisk = File.ReadAllBytes(rig.StagedPath(session, id));

        Assert.Equal(DaemonDb.AssetHeaderBytes + AssetRig.Png.Length, onDisk.Length);
        Assert.NotEqual(AssetRig.Png, onDisk[DaemonDb.AssetHeaderBytes..]);
        Assert.Equal(AssetRig.Png, got.Body);
    }

    public static TheoryData<string> RejectedNames() => ["../x", "..", ".", "a/b", "a\\b", "/etc/passwd", "nul\0byte", "../escape"];

    [Theory]
    [MemberData(nameof(RejectedNames))]
    public async Task Upload_OfANonPlainName_Answers400PlainBasename(string name)
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();

        var reply = await rig.SendAsync("POST", "/assets", rig.Credentials(session, name), AssetRig.Png);

        AssertReply(reply, 400, "refused: X-Dg-Filename must be a plain basename");
    }

    [Fact]
    public async Task Upload_WithNoFilenameHeader_Answers400Required()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();

        var reply = await rig.SendAsync("POST", "/assets", rig.Credentials(session), AssetRig.Png);

        AssertReply(reply, 400, "refused: X-Dg-Filename is required");
    }

    [Fact]
    public async Task Upload_WithABadPercentEncoding_Answers400NotValidPercentEncoding()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var headers = rig.Credentials(session);
        headers[AssetRig.FilenameHeader] = "%ZZ";

        var reply = await rig.SendAsync("POST", "/assets", headers, AssetRig.Png);

        AssertReply(reply, 400, "refused: X-Dg-Filename is not valid percent-encoding");
    }

    [Fact]
    public async Task Upload_FromABrowserOrigin_Answers400BeforeAnyCredentialCheck()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var headers = rig.Credentials(session, "picture.png");
        headers["Origin"] = "https://evil.example";

        var reply = await rig.SendAsync("POST", "/assets", headers, AssetRig.Png);

        AssertReply(reply, 400, "refused: /assets rejects a browser Origin");
    }

    [Fact]
    public async Task Upload_WhenTheAssetRootIsNotADirectory_Answers500FailedToRegister()
    {
        var rig = AssetRig.Prepare();
        await using var _ = rig;
        Directory.CreateDirectory(Path.GetDirectoryName(rig.DefaultRoot)!);
        await File.WriteAllTextAsync(rig.DefaultRoot, "in the way", TestContext.Current.CancellationToken);
        await rig.BootAsync();
        var session = await rig.StartSessionAsync();

        var reply = await rig.SendAsync("POST", "/assets", rig.Credentials(session, "picture.png"), AssetRig.Png);

        AssertReply(reply, 500, "failed to register asset");
    }

    [Fact]
    public async Task Upload_WithAWrongToken_Answers401AndStoresNothing()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var headers = rig.Credentials(session with { Token = new Dg.Core.Credentials.Secret("wrong") }, "picture.png");

        var reply = await rig.SendAsync("POST", "/assets", headers, AssetRig.Png);

        Assert.Equal(401, reply.Status);
        Assert.False(Directory.Exists(Path.Combine(rig.DefaultRoot, session.Id)));
    }

    [Fact]
    public async Task Get_EveryServeResult_GivesTheBunStatusAndText()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var other = await rig.StartSessionAsync();

        var okId = await rig.UploadAsync(session, "picture.png", AssetRig.Png);
        var goneId = await rig.UploadAsync(session, "gone.png", AssetRig.Png);
        var bigId = await rig.UploadAsync(session, "big.png", AssetRig.Png);
        var tamperedId = await rig.UploadAsync(session, "tampered.png", AssetRig.Png);
        File.Delete(rig.StagedPath(session, goneId));
        await using (var big = new FileStream(rig.StagedPath(session, bigId), FileMode.Open, FileAccess.Write))
            big.SetLength(Cap + 28 + 1);
        var tampered = await File.ReadAllBytesAsync(rig.StagedPath(session, tamperedId), TestContext.Current.CancellationToken);
        tampered[^1] ^= 0xff;
        await File.WriteAllBytesAsync(rig.StagedPath(session, tamperedId), tampered, TestContext.Current.CancellationToken);

        var rows = new (string Name, RawReply Reply, int Status, string Text)[]
        {
            ("unauthorized", await rig.SendAsync("GET", $"/assets/{okId}", rig.Credentials(session with { Token = new Dg.Core.Credentials.Secret("wrong") })), 401, "refused: invalid session capability"),
            ("other-session", await rig.GetAsync(other, okId), 404, "asset not found: unknown"),
            ("unknown", await rig.GetAsync(session, Guid.NewGuid().ToString()), 404, "asset not found: unknown"),
            ("missing-file", await rig.GetAsync(session, goneId), 404, "asset not found: staged bytes are gone"),
            ("too-large", await rig.GetAsync(session, bigId), 500, "refused: staged asset exceeds the maximum size"),
            ("corrupt", await rig.GetAsync(session, tamperedId), 500, "refused: staged asset failed integrity checks"),
        };

        foreach (var (name, reply, status, text) in rows)
        {
            Assert.True(reply.Status == status, $"{name}: {reply.Status} {reply.Text}");
            Assert.True(reply.Text == text, $"{name}: {reply.Text}");
            Assert.Equal("nosniff", reply.Header(NoSniffName));
        }
    }

    [Fact]
    public async Task Get_AnAssetWhoseFileIsASymlink_Answers500Unsafe()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symlinks need privileges on Windows");
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var okId = await rig.UploadAsync(session, "picture.png", AssetRig.Png);
        var linkId = await rig.UploadAsync(session, "link.png", AssetRig.Png);
        File.Delete(rig.StagedPath(session, linkId));
        File.CreateSymbolicLink(rig.StagedPath(session, linkId), rig.StagedPath(session, okId));

        var reply = await rig.GetAsync(session, linkId);

        AssertReply(reply, 500, "refused: asset path is unsafe");
        Assert.Equal("nosniff", reply.Header(NoSniffName));
    }

    [Fact]
    public async Task Get_MissingCredentials_Answers401BeforeAnyOtherCheck()
    {
        await using var rig = await AssetRig.StartAsync();

        var reply = await rig.RawAsync("GET", "/assets/%ZZ");

        AssertReply(reply, 401, "refused: missing session credentials");
    }

    [Fact]
    public async Task Get_ABadPercentEncodedId_Answers400AfterTheCredentialCheck()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();

        var reply = await rig.RawAsync("GET", "/assets/%ZZ", rig.Credentials(session));

        AssertReply(reply, 400, "refused: asset id is not valid percent-encoding");
    }

    [Fact]
    public async Task Get_AnIdWithAnEncodedSlash_Answers404Unknown()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();

        var reply = await rig.RawAsync("GET", "/assets/a%2Fb", rig.Credentials(session));

        AssertReply(reply, 404, "asset not found: unknown");
    }

    [Fact]
    public async Task Get_AfterTheSessionClosed_AnswersPrunedBeforeSessionClosed()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var id = await rig.UploadAsync(session, "picture.png", AssetRig.Png);

        await rig.CloseSessionAsync(session);
        var reply = await rig.GetAsync(session, id);

        AssertReply(reply, 404, "asset not found: pruned");
    }

    [Fact]
    public async Task Get_AClosedSessionWhoseRowIsStillActive_AnswersSessionClosed()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var id = await rig.UploadAsync(session, "picture.png", AssetRig.Png);
        await rig.CloseSessionAsync(session);
        AssertReply(await rig.GetAsync(session, id), 404, "asset not found: pruned");
        using (var db = RawDb.Open(rig.DbPath, readOnly: false))
            RawDb.Run(db, $"UPDATE assets SET state = 'active', deleted_at = NULL WHERE id = '{id}'");

        var reply = await rig.GetAsync(session, id);

        AssertReply(reply, 404, "asset not found: session closed");
    }

    public static TheoryData<string, string, string> Dispositions() =>
        new()
        {
            { "photo.png", "image/png", "inline" },
            { "photo.JPG", "image/jpeg", "inline" },
            { "photo.jpeg", "image/jpeg", "inline" },
            { "anim.gif", "image/gif", "inline" },
            { "pic.webp", "image/webp", "inline" },
            { "logo.svg", "image/svg+xml", "attachment; filename=\"logo.svg\"; filename*=UTF-8''logo.svg" },
            { "page.html", "text/html", "attachment; filename=\"page.html\"; filename*=UTF-8''page.html" },
            { "page.htm", "text/html", "attachment; filename=\"page.htm\"; filename*=UTF-8''page.htm" },
            { "README", "application/octet-stream", "attachment; filename=\"README\"; filename*=UTF-8''README" },
            { "it's (a)*é.txt", "application/octet-stream", "attachment; filename=\"it's (a)*_.txt\"; filename*=UTF-8''it%27s%20%28a%29%2A%C3%A9.txt" },
            { "ev\"il.html", "text/html", "attachment; filename=\"ev_il.html\"; filename*=UTF-8''ev%22il.html" },
        };

    [Theory]
    [MemberData(nameof(Dispositions))]
    public async Task Get_GivesTheBunContentTypeAndDispositionBytes(string filename, string contentType, string disposition)
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var id = await rig.UploadAsync(session, filename, AssetRig.Png);

        var reply = await rig.RawAsync("GET", $"/assets/{id}", rig.Credentials(session));

        Assert.Equal(200, reply.Status);
        Assert.Equal(contentType, reply.Header("Content-Type"));
        Assert.Equal(disposition, reply.Header("Content-Disposition"));
        Assert.Equal("nosniff", reply.Header(NoSniffName));
    }

    [Fact]
    public async Task Delete_OwnAsset_Answers204AndTheNextGetIsPruned()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var id = await rig.UploadAsync(session, "picture.png", AssetRig.Png);

        var deleted = await rig.SendAsync("DELETE", $"/assets/{id}", rig.Credentials(session));
        var after = await rig.GetAsync(session, id);

        Assert.Equal(204, deleted.Status);
        Assert.Equal("nosniff", deleted.Header(NoSniffName));
        Assert.False(File.Exists(rig.StagedPath(session, id)));
        AssertReply(after, 404, "asset not found: pruned");
    }

    [Fact]
    public async Task Delete_AnIdWithAnEncodedSlash_Answers400InvalidAssetId()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();

        var reply = await rig.RawAsync("DELETE", "/assets/a%2Fb", rig.Credentials(session));

        AssertReply(reply, 400, "refused: invalid asset id");
    }

    [Fact]
    public async Task Delete_WithoutTheSessionCapability_IsRefusedAndKeepsTheAsset()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var id = await rig.UploadAsync(session, "picture.png", AssetRig.Png);

        var reply = await rig.SendAsync("DELETE", $"/assets/{id}", rig.Credentials(session with { Token = new Dg.Core.Credentials.Secret("wrong") }));

        Assert.Equal(401, reply.Status);
        Assert.True(File.Exists(rig.StagedPath(session, id)));
    }

    [Fact]
    public async Task Delete_AnotherSessionsAsset_Answers204AndKeepsTheOwnersAsset()
    {
        await using var rig = await AssetRig.StartAsync();
        var owner = await rig.StartSessionAsync();
        var other = await rig.StartSessionAsync();
        var id = await rig.UploadAsync(owner, "picture.png", AssetRig.Png);

        var reply = await rig.SendAsync("DELETE", $"/assets/{id}", rig.Credentials(other));
        var got = await rig.GetAsync(owner, id);

        Assert.Equal(204, reply.Status);
        Assert.Equal(200, got.Status);
        Assert.Equal(AssetRig.Png, got.Body);
    }

    [Fact]
    public async Task Delete_OfAnUnknownFlatId_Answers204()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();

        var reply = await rig.SendAsync("DELETE", $"/assets/{Guid.NewGuid()}", rig.Credentials(session));

        Assert.Equal(204, reply.Status);
        Assert.Equal("nosniff", reply.Header(NoSniffName));
    }
}

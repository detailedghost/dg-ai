using System.Security.Cryptography;
using Dg.Phone.Files;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Files;

public sealed class FileRequestHandlerTests : IDisposable
{
    private const string Code = "12345678-abcdefghijklmnopqrst";

    private readonly FilesRig _rig = new();
    private readonly byte[] _file = RandomNumberGenerator.GetBytes(200);
    private readonly string _x;
    private int _ids;

    public FileRequestHandlerTests()
    {
        _x = Convert.ToHexStringLower(SHA256.HashData(_file));
        Outbox(_x, _file);
    }

    public void Dispose() => _rig.Dispose();

    private FileRequestHandler Handler() => new(_rig.Db, _rig.Root, _rig.Wormhole, _rig.DbTime);

    private string Outbox(string x, byte[] content, string keyId = "default", params string[] recipients)
    {
        PhoneDbHarness.Seed(_rig.Db, "INSERT INTO outbox (sha256, key_id, created_at, phi) VALUES ($x, $key, $at, 0)", ("$x", x), ("$key", keyId), ("$at", FilesRig.Start));
        foreach (var recipient in recipients.Length == 0 ? [_rig.Peer.Pub] : recipients)
            PhoneDbHarness.Seed(_rig.Db, "INSERT INTO outbox_recipients (sha256, pubkey) VALUES ($x, $pub)", ("$x", x), ("$pub", recipient));
        var dir = Directory.CreateDirectory(Path.Join(_rig.Root, "outbox")).FullName;
        var path = Path.Join(dir, x);
        File.WriteAllBytes(path, content);
        return path;
    }

    private ControlRumor Request(
        string? x = null,
        string code = Code,
        string? from = null,
        string keyId = "default",
        long? at = null,
        string? id = null
    ) =>
        new(
            id ?? $"{++_ids:x64}",
            "wrap",
            NostrKinds.FileRequest,
            from ?? _rig.Peer.Pub,
            keyId,
            at ?? FilesRig.Start,
            [["x", x ?? _x], ["code", code]]
        );

    private static string Code2(int n) => $"{10000000 + n}-abcdefghijklmnopqrst";

    private async Task SentAsync(FileRequestHandler handler)
    {
        await handler.SettleAsync();
    }

    [Fact]
    public async Task Handle_FreshRequestFromARecipient_SendsTheOutboxFileOnThatCode()
    {
        using var handler = Handler();

        handler.Handle(Request());
        await SentAsync(handler);

        Assert.True(_rig.Fake.HasOffer(Code));
        Assert.Equal(["send", "--code", Code, "--hide-progress", Path.Join(_rig.Root, "outbox", _x)], Assert.Single(_rig.Fake.Runs).Args);
    }

    [Theory]
    [InlineData("ABCDEF")]
    [InlineData("zz")]
    public async Task Handle_XNotSixtyFourLowercaseHex_IsDropped(string x)
    {
        using var handler = Handler();

        handler.Handle(Request(x: x));
        await SentAsync(handler);

        Assert.Empty(_rig.Fake.Runs);
    }

    [Fact]
    public async Task Handle_RequesterNotAnAllowedRecipient_IsDroppedSilently()
    {
        var other = Dg.Phone.Tests.Receive.Person.New();
        using var handler = Handler();

        handler.Handle(Request(from: other.Pub));
        await SentAsync(handler);

        Assert.Empty(_rig.Fake.Runs);
    }

    [Fact]
    public async Task Handle_AllowedRecipientNoLongerAContact_IsDropped()
    {
        _rig.Db.RemoveContact(_rig.Peer.Npub);
        using var handler = Handler();

        handler.Handle(Request());
        await SentAsync(handler);

        Assert.Empty(_rig.Fake.Runs);
    }

    [Fact]
    public async Task Handle_UnknownX_IsDropped()
    {
        using var handler = Handler();

        handler.Handle(Request(x: new string('b', 64)));
        await SentAsync(handler);

        Assert.Empty(_rig.Fake.Runs);
    }

    [Fact]
    public async Task Handle_RequestOnAnotherKeyThanTheOneThatSentX_IsDropped()
    {
        using var handler = Handler();

        handler.Handle(Request(keyId: "other"));
        await SentAsync(handler);

        Assert.Empty(_rig.Fake.Runs);
    }

    [Fact]
    public async Task Handle_OutboxEntryIsASymlink_IsDropped()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs symlink rights");
        var path = Path.Join(_rig.Root, "outbox", _x);
        var real = Path.Join(_rig.Root, "real");
        File.Move(path, real);
        File.CreateSymbolicLink(path, real);
        using var handler = Handler();

        handler.Handle(Request());
        await SentAsync(handler);

        Assert.Empty(_rig.Fake.Runs);
    }

    [Fact]
    public async Task Handle_OutboxEntryIsAFifo_IsDropped()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs mkfifo");
        var path = Path.Join(_rig.Root, "outbox", _x);
        File.Delete(path);
        Fifo.Make(path);
        using var handler = Handler();

        handler.Handle(Request());
        await SentAsync(handler).WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Empty(_rig.Fake.Runs);
    }

    [Theory]
    [InlineData("1-short")]
    [InlineData("12345678-ABCDEFGHIJKLMNOPQRST")]
    [InlineData("nope")]
    public async Task Handle_CodeOutsideTheWormholeFormat_IsDropped(string code)
    {
        using var handler = Handler();

        handler.Handle(Request(code: code));
        await SentAsync(handler);

        Assert.Empty(_rig.Fake.Runs);
    }

    [Theory]
    [InlineData(-301)]
    [InlineData(301)]
    public async Task Handle_RequestMoreThanFiveMinutesOffTheClock_IsDropped(long skew)
    {
        using var handler = Handler();

        handler.Handle(Request(at: FilesRig.Start + skew));
        await SentAsync(handler);

        Assert.Empty(_rig.Fake.Runs);
    }

    [Fact]
    public async Task Handle_RequestJustInsideTheSkew_IsAccepted()
    {
        using var handler = Handler();

        handler.Handle(Request(at: FilesRig.Start - 300));
        await SentAsync(handler);

        Assert.Single(_rig.Fake.Runs);
    }

    [Fact]
    public async Task Handle_SameRumorIdTwice_SendsOnce()
    {
        using var handler = Handler();

        handler.Handle(Request(id: "same"));
        await SentAsync(handler);
        handler.Handle(Request(id: "same", code: Code2(1)));
        await SentAsync(handler);

        Assert.Single(_rig.Fake.Runs);
    }

    [Fact]
    public async Task Handle_SameCodeUnderANewRumorId_SendsOnce()
    {
        using var handler = Handler();

        handler.Handle(Request());
        await SentAsync(handler);
        handler.Handle(Request());
        await SentAsync(handler);

        Assert.Single(_rig.Fake.Runs);
    }

    [Fact]
    public async Task Handle_RefusedBeforeAuthorization_DoesNotSpendTheCode()
    {
        var stranger = Dg.Phone.Tests.Receive.Person.New();
        using var handler = Handler();

        handler.Handle(Request(from: stranger.Pub));
        handler.Handle(Request());
        await SentAsync(handler);

        Assert.Single(_rig.Fake.Runs);
    }

    [Fact]
    public async Task Handle_RefusedByTheOpenSlotCheck_DoesNotSpendTheRumorId()
    {
        _rig.Fake.SendHangs = true;
        _rig.Wormhole = new WormholeClient(_rig.Root, _rig.Fake.Options(new WormholeLimits(10_000, 3_000, 20)));
        using var handler = Handler();
        handler.Handle(Request(id: "first", code: Code2(1)));
        await FilesRig.WaitUntilAsync(() => _rig.Fake.Runs.Count == 1);

        handler.Handle(Request(id: "second", code: Code2(2)));
        await SentAsync(handler);
        _rig.Fake.SendHangs = false;
        handler.Handle(Request(id: "second", code: Code2(2)));
        await SentAsync(handler);

        Assert.True(_rig.Fake.HasOffer(Code2(2)));
    }

    [Fact]
    public async Task Handle_SecondRequestForTheSameRequesterAndX_IsDroppedWhileTheFirstIsOpen()
    {
        _rig.Fake.SendHangs = true;
        using var handler = Handler();

        handler.Handle(Request(code: Code2(1)));
        await FilesRig.WaitUntilAsync(() => _rig.Fake.Runs.Count == 1);
        handler.Handle(Request(code: Code2(2)));
        handler.Stop();
        await SentAsync(handler);

        Assert.Single(_rig.Fake.Runs);
    }

    [Fact]
    public async Task Handle_SixDistinctFilesAtOnce_RunsOneSendAndQueuesFourThenDropsTheRest()
    {
        _rig.Fake.SendHangs = true;
        string[] xs = ["a", "b", "c", "d", "e", "f"];
        foreach (var letter in xs)
            Outbox(new string(letter[0], 64), [1]);
        using var handler = Handler();

        foreach (var letter in xs)
            handler.Handle(Request(x: new string(letter[0], 64), code: Code2(letter[0])));
        await FilesRig.WaitUntilAsync(() => _rig.Fake.Runs.Count == 1);
        _rig.Fake.SendHangs = false;
        var active = _rig.Fake.Runs.Single();
        handler.Stop();
        await SentAsync(handler);

        Assert.Single(_rig.Fake.Runs);
        Assert.Equal(Path.Join(_rig.Root, "outbox", new string('a', 64)), active.Args[^1]);
    }

    [Fact]
    public async Task Handle_FiveQueuedBehindOneRunningSend_DropsTheSixthRequest()
    {
        _rig.Fake.SendHangs = true;
        _rig.Wormhole = new WormholeClient(_rig.Root, _rig.Fake.Options(new WormholeLimits(10_000, 100, 20)));
        string[] xs = ["a", "b", "c", "d", "e", "f"];
        foreach (var letter in xs)
            Outbox(new string(letter[0], 64), [1]);
        using var handler = Handler();

        foreach (var letter in xs)
            handler.Handle(Request(x: new string(letter[0], 64), code: Code2(letter[0])));
        await SentAsync(handler);

        Assert.Equal(5, _rig.Fake.Runs.Count);
    }

    [Fact]
    public async Task Handle_MoreThanTheDailyCapForOneContact_IsDropped()
    {
        using var handler = Handler();

        for (var i = 0; i < FileRequestHandler.DailyRequestCap + 3; i++)
        {
            var x = Convert.ToHexStringLower(SHA256.HashData([(byte)i, 1]));
            Outbox(x, [1]);
            handler.Handle(Request(x: x, code: Code2(i)));
            await SentAsync(handler);
        }

        Assert.Equal(FileRequestHandler.DailyRequestCap, _rig.Fake.Runs.Count);
    }

    [Fact]
    public async Task Stop_WhileASendRuns_KillsItAndDropsLaterRequests()
    {
        _rig.Fake.SendHangs = true;
        using var handler = Handler();
        handler.Handle(Request());
        await FilesRig.WaitUntilAsync(() => _rig.Fake.Runs.Count == 1);

        handler.Stop();
        await SentAsync(handler);
        handler.Handle(Request(code: Code2(9)));
        await SentAsync(handler);

        Assert.Single(_rig.Fake.Runs);
    }

    [Fact]
    public async Task Handle_SendNeverEnds_FreesTheSlotAtTheSendDeadline()
    {
        _rig.Fake.SendHangs = true;
        _rig.Wormhole = new WormholeClient(_rig.Root, _rig.Fake.Options(new WormholeLimits(10_000, 150, 20)));
        using var handler = Handler();

        handler.Handle(Request());
        await SentAsync(handler);
        _rig.Fake.SendHangs = false;
        handler.Handle(Request(code: Code2(5), id: "again"));
        await SentAsync(handler);

        Assert.Equal(2, _rig.Fake.Runs.Count);
    }
}

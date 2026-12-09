using System.Security.Cryptography;
using Dg.Phone.Files;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Receive;
using Dg.Phone.Tests.Relay;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Files;

internal sealed record SealedImage(byte[] Plain, byte[] Cipher, string X, string Ox, string Key, string Nonce);

internal sealed class FilesRig : IDisposable
{
    public const string RelayUrl = "wss://relay.example";

    private readonly PhoneDbHarness _harness = new();

    public FilesRig()
    {
        Db = _harness.Open();
        Me = Person.New();
        Peer = Person.New();
        PhoneDbHarness.SeedKey(Db, "default");
        PhoneStore.AddContact(
            Db,
            new ContactRecord(Peer.Npub, "alice", [RelayUrl], "default", Start, "accept", null, null, null)
        );
        Wormhole = new WormholeClient(Root, Fake.Options());
    }

    public const long Start = PhoneDbHarness.Start;

    public PhoneDb Db { get; }

    public string Root => _harness.Dir;

    public Person Me { get; }

    public Person Peer { get; }

    public FakeWormhole Fake { get; } = new();

    public FakePool Pool { get; } = new();

    public ManualTime Time { get; } = new();

    public WormholeClient Wormhole { get; set; }

    public MutableTime DbTime => _harness.Time;

    public KeyEntry MeKey => Me.Key();

    public static SealedImage Image(int pixels = 2)
    {
        var plain = PngBytes(pixels, pixels);
        var key = RandomNumberGenerator.GetBytes(32);
        var nonce = RandomNumberGenerator.GetBytes(12);
        var cipher = new byte[plain.Length + 16];
        using (var gcm = new AesGcm(key, 16))
            gcm.Encrypt(nonce, plain, cipher.AsSpan(0, plain.Length), cipher.AsSpan(plain.Length));
        return new SealedImage(
            plain,
            cipher,
            Convert.ToHexStringLower(SHA256.HashData(cipher)),
            Convert.ToHexStringLower(SHA256.HashData(plain)),
            Convert.ToHexStringLower(key),
            Convert.ToHexStringLower(nonce)
        );
    }

    public static byte[] PngBytes(int width, int height)
    {
        var bytes = new byte[33];
        new byte[] { 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13 }.CopyTo(bytes, 0);
        "IHDR"u8.CopyTo(bytes.AsSpan(12));
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(bytes.AsSpan(16), (uint)width);
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(bytes.AsSpan(20), (uint)height);
        return bytes;
    }

    public void Pending(string id, SealedImage image, long nextAt = Start, long? deadline = null, bool phi = false)
    {
        Db.AddMessage(
            new MessageWrite(id, "in", Start, Peer.Npub, Peer.Npub, ImageText.Pending, 0, Phi: phi)
        );
        Db.AddImageFetch(
            new ImageFetchWrite(
                id,
                Peer.Pub,
                "default",
                image.X,
                image.Ox,
                image.Cipher.Length,
                image.Key,
                image.Nonce,
                nextAt,
                deadline ?? Start + (phi ? PhoneDb.PhiTtlSeconds : PhoneDb.MessageTtlSeconds)
            )
        );
    }

    public void PeerAnswersWith(SealedImage image) =>
        Pool.Ack = (_, wrapped) =>
        {
            Answer(wrapped, image);
            return ValueTask.FromResult(new PublishAck(true));
        };

    public void Answer(NostrEvent wrapped, SealedImage image)
    {
        var opened = Nip59.Unwrap(wrapped, [Peer.Key()]);
        if (opened.Rumor is not { Kind: NostrKinds.FileRequest } rumor)
            return;
        Fake.Offer(RumorBody.TagValue(rumor.Tags, "code")!, image.Cipher, image.X);
    }

    public ImageReceiver Receiver(
        Action? onFinish = null,
        Dg.Phone.Vault.VaultKeyCache? vault = null,
        FileRequester? requester = null
    ) =>
        new(
            new ImageReceiverOptions
            {
                Db = Db,
                PhoneRoot = Root,
                Requester = requester ?? new FileRequester(Pool, Wormhole, Time),
                Time = Time,
                Keys = () => [MeKey],
                OnFinish = onFinish ?? (() => { }),
                Vault = vault,
            }
        );

    public MessageRow Row(string id) => Db.GetMessage(id)!;

    public static async Task WaitUntilAsync(Func<bool> condition)
    {
        for (var i = 0; i < 500 && !condition(); i++)
            await Task.Delay(10, TestContext.Current.CancellationToken);
        Assert.True(condition());
    }

    public void Dispose()
    {
        Db.Dispose();
        _harness.Dispose();
    }
}

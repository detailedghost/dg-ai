using System.Security.Cryptography;
using System.Text;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;
using Dg.Phone.Vault;

namespace Dg.Phone.Tests.Vault;

public sealed class VaultItemsTests : IDisposable
{
    private const string File = "vault/sealed.json";
    private const long Now = PhoneDbHarness.Start;

    private readonly PhoneDbHarness _harness = new();
    private readonly PhoneDb _db;

    public VaultItemsTests() => _db = _harness.Open();

    public static TheoryData<string> Rows => PhoneFixtures.RowNames(File, "rows");

    public void Dispose()
    {
        _db.Dispose();
        _harness.Dispose();
    }

    [Theory]
    [MemberData(nameof(Rows))]
    public void Store_FixtureKeyAndNonce_WritesTheBytesBunSealed(string name)
    {
        var row = PhoneFixtures.Row(File, "rows", name);
        var meta = row.GetProperty("row");
        var stored = VaultItems.Store(
            _db,
            _harness.Dir,
            "item-1",
            meta.Text("sender"),
            row.Bytes("plain"),
            new PeriodKey("2027-w02", row.Bytes("key")),
            null,
            Now,
            FixedRandom(meta.Text("id"), row.Text("nonce"))
        );

        Assert.Equal(meta.Text("id"), stored.Id);
        Assert.Equal(meta.GetProperty("expires_at").GetInt64(), stored.ExpiresAt);
        Assert.Equal(row.Text("type"), stored.Type);
        Assert.Equal(row.Bytes("sealed"), System.IO.File.ReadAllBytes(Path.Join(_harness.Dir, "vault", stored.Id)));
    }

    [Theory]
    [MemberData(nameof(Rows))]
    public void Seal_BunSealedFixture_OpensWithTheSameAadInCSharp(string name)
    {
        var row = PhoneFixtures.Row(File, "rows", name);
        var meta = row.GetProperty("row");
        var sealedBytes = row.Bytes("sealed");
        var aad = Encoding.UTF8.GetBytes($"{meta.Text("id")}\n{meta.Text("sender")}\n{meta.GetProperty("expires_at").GetInt64()}");
        var plain = new byte[sealedBytes.Length - VaultNames.SealedOverheadBytes];

        using var gcm = new AesGcm(row.Bytes("key"), VaultNames.TagBytes);
        gcm.Decrypt(
            sealedBytes.AsSpan(0, VaultNames.NonceBytes),
            sealedBytes.AsSpan(VaultNames.NonceBytes, plain.Length),
            sealedBytes.AsSpan(VaultNames.NonceBytes + plain.Length),
            plain,
            aad
        );

        Assert.Equal(row.Bytes("plain"), plain);
    }

    [Fact]
    public void Store_Item_RecordsTheRowAndKeepsTheFileNamedByIdNotName()
    {
        var stored = VaultItems.Store(_db, _harness.Dir, "Lab-1.txt", "npub1s", [1, 2, 3], Key(), "ext", Now);

        Assert.Equal("lab-1.txt", stored.Name);
        Assert.Equal("2027-w02", stored.KeyPeriod);
        Assert.Equal(Now + PhoneDb.PhiTtlSeconds, stored.ExpiresAt);
        Assert.Equal("ext", stored.Ext);
        Assert.Equal(3, stored.Size);
        Assert.True(_db.VaultNameTaken("LAB-1.TXT"));
        Assert.Equal([stored.Id], Directory.GetFiles(Path.Join(_harness.Dir, "vault")).Select(Path.GetFileName));
    }

    [Fact]
    public void Store_TakenName_ThrowsAndLeavesNoNewFile()
    {
        VaultItems.Store(_db, _harness.Dir, "dup", "npub1s", [1], Key(), null, Now);

        Assert.Throws<IOException>(() => VaultItems.Store(_db, _harness.Dir, "DUP", "npub1s", [2], Key(), null, Now));

        Assert.Single(Directory.GetFiles(Path.Join(_harness.Dir, "vault")));
    }

    [Theory]
    [InlineData("")]
    [InlineData(".hidden")]
    [InlineData("a/b")]
    [InlineData("a..b")]
    public void Store_BadName_Throws(string name)
    {
        Assert.Throws<ArgumentException>(() => VaultItems.Store(_db, _harness.Dir, name, "npub1s", [1], Key(), null, Now));
    }

    [Fact]
    public void Store_ImageBytes_AreTypedByMagicAndOtherBytesAsBinary()
    {
        var png = VaultItems.Store(_db, _harness.Dir, "img", "npub1s", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0], Key(), null, Now);
        var binary = VaultItems.Store(_db, _harness.Dir, "bin", "npub1s", [0xff, 0xfe], Key(), null, Now);

        Assert.Equal("image/png", png.Type);
        Assert.Equal("application/octet-stream", binary.Type);
    }

    [Theory]
    [InlineData("a", true)]
    [InlineData("lab-1.txt", true)]
    [InlineData("Mom_2", true)]
    [InlineData("0", true)]
    [InlineData("", false)]
    [InlineData("-a", false)]
    [InlineData("a/b", false)]
    [InlineData("a..b", false)]
    public void IsName_ByRule_MatchesTheBunRule(string name, bool valid)
    {
        Assert.Equal(valid, VaultItems.IsName(name));
    }

    [Fact]
    public void IsName_SixtyFourCharacters_PassesAndSixtyFiveFails()
    {
        Assert.True(VaultItems.IsName(new string('a', 64)));
        Assert.False(VaultItems.IsName(new string('a', 65)));
    }

    [Fact]
    public void ReceivedName_Handle_UsesHandleLocalMinuteAndFourHex()
    {
        var name = VaultItems.ReceivedName("alice", Now, _ => false, count => new byte[count], TimeZoneInfo.Utc);

        Assert.Equal("alice-202701150800-0000", name);
    }

    [Fact]
    public void ReceivedName_NoHandle_UsesUnknownAndSkipsATakenName()
    {
        var calls = 0;

        var name = VaultItems.ReceivedName(
            null,
            Now,
            _ => ++calls == 1,
            count => Enumerable.Repeat((byte)calls, count).ToArray(),
            TimeZoneInfo.Utc
        );

        Assert.StartsWith("unknown-202701150800-", name);
        Assert.Equal(2, calls);
    }

    [Fact]
    public void ReceivedName_EveryNameTaken_Throws()
    {
        Assert.Throws<IOException>(() => VaultItems.ReceivedName("alice", Now, _ => true));
    }

    [Fact]
    public void SealReceived_Handle_GivesThePlaceholderTextAndTheRow()
    {
        var sealedItem = VaultItems.SealReceived(
            _db,
            _harness.Dir,
            Key(),
            "npub1s",
            "15551234",
            [1],
            null,
            Now,
            zone: TimeZoneInfo.Utc
        );

        Assert.Equal($"[PHI: vault item {sealedItem.Row.Name} from +15551234]", sealedItem.Text);
        Assert.StartsWith("15551234-202701150800-", sealedItem.Row.Name);
    }

    [Fact]
    public void Delete_StoredItem_RemovesTheRowAndTheFile()
    {
        var stored = VaultItems.Store(_db, _harness.Dir, "gone", "npub1s", [1], Key(), null, Now);

        VaultItems.Delete(_db, _harness.Dir, stored.Id);

        Assert.False(_db.VaultNameTaken("gone"));
        Assert.Empty(Directory.GetFiles(Path.Join(_harness.Dir, "vault")));
    }

    [Fact]
    public void Store_Item_LeavesAPrivateFile()
    {
        var stored = VaultItems.Store(_db, _harness.Dir, "mode", "npub1s", [1], Key(), null, Now);

        if (!OperatingSystem.IsWindows())
            Assert.Equal(
                UnixFileMode.UserRead | UnixFileMode.UserWrite,
                System.IO.File.GetUnixFileMode(Path.Join(_harness.Dir, "vault", stored.Id))
            );
    }

    private static PeriodKey Key() => new("2027-w02", Enumerable.Repeat((byte)7, 32).ToArray());

    private static Func<int, byte[]> FixedRandom(string idHex, string nonceHex) =>
        count =>
            count switch
            {
                16 => Convert.FromHexString(idHex),
                12 => Convert.FromHexString(nonceHex),
                _ => new byte[count],
            };
}

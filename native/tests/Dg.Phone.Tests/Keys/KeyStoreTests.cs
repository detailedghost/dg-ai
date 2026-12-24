using System.Security.Cryptography;
using System.Text;
using Dg.Core.Credentials;
using Dg.Phone.Crypto;
using Dg.Phone.Keys;
using Dg.Phone.Store;
using Dg.Phone.Tests.Listener;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Keys;

public sealed class KeyStoreTests : IDisposable
{
    private static readonly string DefaultName = KeyStore.CredentialName("default");

    private readonly PhoneDbHarness _harness = new();
    private readonly PhoneDb _db;
    private readonly FakeCredentials _credentials = new();
    private readonly KeyStore _keys;

    public KeyStoreTests()
    {
        _db = _harness.Open();
        _keys = new KeyStore(_db, _credentials);
    }

    public void Dispose()
    {
        _db.Dispose();
        _harness.Dispose();
    }

    private sealed class FakeCredentials : ICredentialStore
    {
        public Dictionary<string, string> Values { get; } = [];

        public List<string> Reads { get; } = [];

        public Exception? Failure { get; set; }

        public ValueTask<string?> GetAsync(string name, CancellationToken cancellationToken)
        {
            Reads.Add(name);
            cancellationToken.ThrowIfCancellationRequested();
            if (Failure is not null)
                throw Failure;
            return ValueTask.FromResult(Values.TryGetValue(name, out var value) ? value : null);
        }
    }

    private static byte[] Secret(string label) =>
        SHA256.HashData(Encoding.UTF8.GetBytes($"phone:keys:{label}"));

    private static string Pub(byte[] secret) =>
        Convert.ToHexStringLower(Schnorr.GetPublicKey(secret));

    private void FileKey(string id, byte[] secret) =>
        PhoneDbHarness.Seed(
            _db,
            "INSERT INTO keys (id, nsec, in_store, created_at) VALUES ($id, $nsec, 0, $at)",
            ("$id", id),
            ("$nsec", Nip19.EncodeNsec(secret)),
            ("$at", PhoneDbHarness.Start)
        );

    private void StoreKey(string id) =>
        PhoneDbHarness.Seed(
            _db,
            "INSERT INTO keys (id, nsec, in_store, created_at) VALUES ($id, NULL, 1, $at)",
            ("$id", id),
            ("$at", PhoneDbHarness.Start)
        );

    [Fact]
    public async Task LoadAsync_NoRow_IsNull()
    {
        Assert.Null(await _keys.LoadAsync("default", TestContext.Current.CancellationToken));
        Assert.Empty(_credentials.Reads);
    }

    [Fact]
    public async Task LoadAsync_FileKey_ReadsWithoutTheStore()
    {
        var secret = Secret("file");
        FileKey("default", secret);
        _credentials.Failure = new IOException("daemon down");

        var loaded = await _keys.LoadAsync("default", TestContext.Current.CancellationToken);

        Assert.Equal(KeyStoreMode.File, loaded!.Mode);
        Assert.Equal(secret, loaded.Secret);
        Assert.Empty(_credentials.Reads);
    }

    [Fact]
    public async Task LoadAllAsync_FileAndStoreKeys_CarryThePublicKeyOfTheirSecret()
    {
        var fileSecret = Secret("file-pub");
        var storeSecret = Secret("store-pub");
        FileKey("a", fileSecret);
        StoreKey("b");
        _credentials.Values[KeyStore.CredentialName("b")] = Nip19.EncodeNsec(storeSecret);

        var all = await _keys.LoadAllAsync(TestContext.Current.CancellationToken);

        Assert.Equal(
            [Convert.ToHexStringLower(Schnorr.GetPublicKey(fileSecret)), Convert.ToHexStringLower(Schnorr.GetPublicKey(storeSecret))],
            all.Keys.OrderBy(k => k.Id, StringComparer.Ordinal).Select(k => k.Pub)
        );
        Assert.All(all.Keys, k => Assert.Equal(k.Pub, Convert.ToHexStringLower(Schnorr.GetPublicKey(k.Secret))));
    }

    [Fact]
    public async Task LoadAsync_StoreKey_ReadsThroughTheCredentialStoreByItsName()
    {
        var secret = Secret("store");
        StoreKey("default");
        _credentials.Values[DefaultName] = $"  {Nip19.EncodeNsec(secret)}\n";

        var loaded = await _keys.LoadAsync("default", TestContext.Current.CancellationToken);

        Assert.Equal(KeyStoreMode.Store, loaded!.Mode);
        Assert.Equal(secret, loaded.Secret);
        Assert.Equal([DefaultName], _credentials.Reads);
        Assert.Equal("phone-friend/work/nostr-key", KeyStore.CredentialName("work"));
    }

    [Fact]
    public async Task LoadAsync_StoreModeKeyTheStoreDoesNotHold_FailsNamingTheCredential()
    {
        StoreKey("default");

        var thrown = await Assert.ThrowsAsync<KeyException>(async () =>
            await _keys.LoadAsync("default", TestContext.Current.CancellationToken)
        );

        Assert.Equal($"the dg credential store has no {DefaultName}", thrown.Message);
    }

    [Fact]
    public async Task LoadAsync_StoredValueThatIsNotAnNsec_FailsWithoutEchoingIt()
    {
        StoreKey("default");
        _credentials.Values[DefaultName] = "nsec1notarealkeybutsecret";

        var thrown = await Assert.ThrowsAsync<KeyException>(async () =>
            await _keys.LoadAsync("default", TestContext.Current.CancellationToken)
        );

        Assert.Equal($"the credential {DefaultName} does not hold a valid nsec", thrown.Message);
        Assert.DoesNotContain("notarealkeybutsecret", thrown.Message);
    }

    [Fact]
    public async Task LoadAsync_StoreThatCannotBeReached_SaysSoWithTheCause()
    {
        StoreKey("default");
        _credentials.Failure = new GrantStoreException(
            "dg daemon is not running; start it with dg agent start"
        );

        var thrown = await Assert.ThrowsAsync<KeyException>(async () =>
            await _keys.LoadAsync("default", TestContext.Current.CancellationToken)
        );

        Assert.Equal(
            "your phone key is in the dg credential store, which is not reachable: dg daemon is not running; start it with dg agent start",
            thrown.Message
        );
    }

    [Theory]
    [InlineData("70000")]
    [InlineData("-1")]
    [InlineData("8080.5")]
    public async Task LoadAsync_DaemonPidFileWithAnInvalidPort_SaysTheStoreIsNotRunning(string port)
    {
        var root = Directory.CreateTempSubdirectory("dg-phone-keys-").FullName;
        try
        {
            var paths = PidTestPaths.In(root);
            Directory.CreateDirectory(paths.GrantsDir);
            Directory.CreateDirectory(paths.DaemonDir);
            File.WriteAllText(Path.Combine(paths.GrantsDir, "phone-friend.token"), "grant-token\n");
            File.WriteAllText(
                paths.PidPath,
                $$$"""{"pid":{{{Environment.ProcessId}}},"port":{{{port}}},"instanceId":"x","versions":{"package":"9.7.0","protocol":1}}"""
            );
            StoreKey("default");
            var keys = new KeyStore(_db, new GrantCredentialStore(paths));

            var thrown = await Assert.ThrowsAsync<KeyException>(async () =>
                await keys.LoadAsync("default", TestContext.Current.CancellationToken)
            );

            Assert.Equal(
                "your phone key is in the dg credential store, which is not reachable: dg daemon is not running; start it with dg agent start",
                thrown.Message
            );
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public async Task LoadAsync_FileRowWithABadNsec_FailsNamingTheKeyId()
    {
        PhoneDbHarness.Seed(
            _db,
            "INSERT INTO keys (id, nsec, in_store, created_at) VALUES ('default', 'garbage', 0, 1)"
        );

        var thrown = await Assert.ThrowsAsync<KeyException>(async () =>
            await _keys.LoadAsync("default", TestContext.Current.CancellationToken)
        );

        Assert.Equal(
            "the phone database does not hold a valid nsec for key \"default\"",
            thrown.Message
        );
    }

    [Fact]
    public async Task LoadAsync_CanceledWhileReadingTheStore_PropagatesTheCancellation()
    {
        StoreKey("default");
        using var canceled = new CancellationTokenSource();
        await canceled.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(async () =>
            await _keys.LoadAsync("default", canceled.Token)
        );
    }

    [Fact]
    public async Task LoadAllAsync_EveryKeyRow_IsKeyedByIdAndPublicKey()
    {
        var file = Secret("file");
        var stored = Secret("stored");
        FileKey("default", file);
        StoreKey("work");
        _credentials.Values[KeyStore.CredentialName("work")] = Nip19.EncodeNsec(stored);

        var loaded = await _keys.LoadAllAsync(TestContext.Current.CancellationToken);

        Assert.Empty(loaded.Unreadable);
        Assert.Equal(["default", "work"], loaded.Keys.Select(key => key.Id));
        Assert.Equal([Pub(file), Pub(stored)], loaded.Keys.Select(key => key.Pub));
        Assert.Equal(stored, loaded.Keys[1].Secret);
    }

    [Fact]
    public async Task LoadAllAsync_NoKeyEverCreated_IsEmpty()
    {
        var loaded = await _keys.LoadAllAsync(TestContext.Current.CancellationToken);

        Assert.Empty(loaded.Keys);
        Assert.Empty(loaded.Unreadable);
    }

    [Fact]
    public async Task LoadAllAsync_KeyRowWhoseStoreIsUnreachable_IsReportedNotDropped()
    {
        FileKey("default", Secret("file"));
        StoreKey("work");

        var loaded = await _keys.LoadAllAsync(TestContext.Current.CancellationToken);

        Assert.Equal(["default"], loaded.Keys.Select(key => key.Id));
        Assert.Equal(["work"], loaded.Unreadable);
    }

    [Fact]
    public async Task LoadNumberKeyAsync_NoNumberKeySetting_LoadsTheDefaultKeyAndSavesTheSetting()
    {
        var secret = Secret("file");
        FileKey("default", secret);

        var loaded = await _keys.LoadNumberKeyAsync(TestContext.Current.CancellationToken);

        Assert.Equal(secret, loaded!.Secret);
        Assert.Equal("\"default\"", _db.GetJson("number_key"));
    }

    [Fact]
    public async Task LoadNumberKeyAsync_SettingNamesAKeyRow_LoadsThatKey()
    {
        var secret = Secret("work");
        FileKey("default", Secret("file"));
        FileKey("work", secret);
        _db.SetJson("number_key", "\"work\"");

        var loaded = await _keys.LoadNumberKeyAsync(TestContext.Current.CancellationToken);

        Assert.Equal(secret, loaded!.Secret);
    }

    [Fact]
    public async Task LoadNumberKeyAsync_SettingNamesNoRow_IsNull()
    {
        _db.SetJson("number_key", "\"default\"");

        Assert.Null(await _keys.LoadNumberKeyAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task LoadAsync_FileKeyThatIsAllZero_IsRejectedAsNotValid()
    {
        PhoneDbHarness.Seed(
            _db,
            "INSERT INTO keys (id, nsec, in_store, created_at) VALUES ('default', $nsec, 0, 0)",
            ("$nsec", Nip19.EncodeNsec(new byte[32]))
        );

        var thrown = await Assert.ThrowsAsync<KeyException>(async () => await _keys.LoadAsync("default", TestContext.Current.CancellationToken));

        Assert.Equal("the phone database does not hold a valid nsec for key \"default\"", thrown.Message);
    }

    [Fact]
    public async Task LoadAsync_StoreKeyThatIsAllZero_IsRejectedAsNotValid()
    {
        StoreKey("default");
        _credentials.Values[DefaultName] = Nip19.EncodeNsec(new byte[32]);

        var thrown = await Assert.ThrowsAsync<KeyException>(async () => await _keys.LoadAsync("default", TestContext.Current.CancellationToken));

        Assert.Equal($"the credential {DefaultName} does not hold a valid nsec", thrown.Message);
    }
}

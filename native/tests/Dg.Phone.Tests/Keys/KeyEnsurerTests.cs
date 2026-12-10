using System.Security.Cryptography;
using Dg.Core.Credentials;
using Dg.Phone.Crypto;
using Dg.Phone.Keys;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Keys;

public sealed class KeyEnsurerTests : IDisposable
{
    private const string Id = "agent-ada";

    private static readonly string Name = KeyStore.CredentialName(Id);

    private readonly PhoneDbHarness _harness = new();
    private readonly PhoneDb _db;
    private readonly FakeVault _vault = new();
    private readonly KeyStore _keys;
    private readonly List<string> _errors = [];
    private readonly KeyEnsurer _ensurer;

    public KeyEnsurerTests()
    {
        _db = _harness.Open();
        _keys = new KeyStore(_db, _vault);
        _ensurer = new KeyEnsurer(_db, _keys, _vault, _errors.Add);
    }

    public void Dispose()
    {
        _db.Dispose();
        _harness.Dispose();
    }

    private sealed class FakeVault : IKeyVault, ICredentialStore
    {
        public bool Session { get; set; }

        public Dictionary<string, string> Values { get; } = [];

        public List<string> Calls { get; } = [];

        public Exception? SetFailure { get; set; }

        public Func<string, string>? Rewrite { get; set; }

        public ValueTask<bool> HasSessionAsync(CancellationToken cancellationToken) =>
            ValueTask.FromResult(Session);

        public ValueTask<string?> GetAsync(string name, CancellationToken cancellationToken) =>
            ValueTask.FromResult(Values.TryGetValue(name, out var value) ? value : null);

        public ValueTask SetAsync(string name, string value, CancellationToken cancellationToken)
        {
            Calls.Add($"set {name}");
            if (SetFailure is not null)
                throw SetFailure;
            Values[name] = Rewrite?.Invoke(value) ?? value;
            return ValueTask.CompletedTask;
        }

        public ValueTask GrantAsync(string prefix, CancellationToken cancellationToken)
        {
            Calls.Add($"grant {prefix}");
            return ValueTask.CompletedTask;
        }

        public ValueTask<bool> DeleteAsync(string name, CancellationToken cancellationToken)
        {
            Calls.Add($"delete {name}");
            return ValueTask.FromResult(Values.Remove(name));
        }
    }

    [Fact]
    public async Task EnsureAsync_NoSession_MakesAFileKeyAndKeepsItOnTheNextCall()
    {
        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        var row = _db.GetKey(Id)!;
        Assert.NotNull(row.Nsec);
        Assert.Equal(0, row.InStore);
        Assert.Empty(_vault.Calls);
        var first = row.Nsec;

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Equal(first, _db.GetKey(Id)!.Nsec);
    }

    [Fact]
    public async Task EnsureAsync_Session_MakesTheKeyInTheStoreAndDropsTheFileCopy()
    {
        _vault.Session = true;

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Equal(["set " + Name, "grant phone-friend"], _vault.Calls);
        var row = _db.GetKey(Id)!;
        Assert.Null(row.Nsec);
        Assert.Equal(1, row.InStore);
        var loaded = await _keys.LoadAsync(Id, TestContext.Current.CancellationToken);
        Assert.Equal(Nip19.DecodeNsec(_vault.Values[Name]), loaded!.Secret);
    }

    [Fact]
    public async Task EnsureAsync_FileKeyAndASession_MovesTheSameKeyIntoTheStore()
    {
        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);
        var secret = Nip19.DecodeNsec(_db.GetKey(Id)!.Nsec!);
        _vault.Session = true;

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Equal(Nip19.EncodeNsec(secret), _vault.Values[Name]);
        Assert.Null(_db.GetKey(Id)!.Nsec);
        Assert.Equal(1, _db.GetKey(Id)!.InStore);
    }

    [Fact]
    public async Task EnsureAsync_KeyAlreadyInTheStore_TouchesNothing()
    {
        _vault.Session = true;
        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);
        _vault.Calls.Clear();

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Empty(_vault.Calls);
    }

    [Fact]
    public async Task EnsureAsync_StoreRefusesTheKey_KeepsAFileKeyAndSaysSo()
    {
        _vault.Session = true;
        _vault.SetFailure = new IOException("daemon went away");

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.NotNull(_db.GetKey(Id)!.Nsec);
        Assert.Equal(0, _db.GetKey(Id)!.InStore);
        Assert.Equal(
            ["phone: the dg credential store did not take the key, so it stays in the phone database: daemon went away"],
            _errors
        );
    }

    [Fact]
    public async Task EnsureAsync_ReadBackDiffers_LeavesTheOtherWritersKeyAndMarksNothing()
    {
        _vault.Session = true;
        var other = Nip19.EncodeNsec(RandomNumberGenerator.GetBytes(32));
        _vault.Rewrite = _ => other;

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.DoesNotContain(_vault.Calls, call => call.StartsWith("delete", StringComparison.Ordinal));
        Assert.Equal(other, _vault.Values[Name]);
        Assert.Empty(_errors);
        Assert.NotNull(_db.GetKey(Id)!.Nsec);
        Assert.Equal(0, _db.GetKey(Id)!.InStore);
    }

    [Fact]
    public async Task EnsureAsync_OtherWriterMarkedTheKeyInStoreDuringTheRace_KeepsItAndMakesNoFileKey()
    {
        _vault.Session = true;
        var other = Nip19.EncodeNsec(RandomNumberGenerator.GetBytes(32));
        _vault.Rewrite = _ =>
        {
            _db.PutKey(new KeyWrite(Id, null, 1));
            return other;
        };

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Null(_db.GetKey(Id)!.Nsec);
        Assert.Equal(1, _db.GetKey(Id)!.InStore);
        Assert.Empty(_errors);
    }
}

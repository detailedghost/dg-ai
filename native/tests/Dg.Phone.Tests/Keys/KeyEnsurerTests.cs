using System.Security.Cryptography;
using Dg.Core.Credentials;
using Dg.Phone.Crypto;
using Dg.Phone.Keys;
using Dg.Phone.Store;
using Dg.Phone.Vault;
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
        _ensurer = new KeyEnsurer(_db, _keys, _vault, _harness.Dir, _errors.Add, TimeSpan.FromMilliseconds(300));
    }

    public void Dispose()
    {
        _db.Dispose();
        _harness.Dispose();
    }

    private sealed class FakeVault : IKeyVault, ICredentialStore
    {
        public bool Session { get; set; }

        public Exception? SessionFailure { get; set; }

        public Action? OnSessionLookup { get; set; }

        public Dictionary<string, string> Values { get; } = [];

        public List<string> Calls { get; } = [];

        public Exception? SetFailure { get; set; }

        public Func<string, string>? Rewrite { get; set; }

        public bool RefuseNextReadAfterSet { get; set; }

        public bool SetFailsAfterWriting { get; set; }

        public Exception? GetFailure { get; set; }

        public Exception? DeleteFailure { get; set; }

        public TimeSpan SetDelay { get; set; }

        private bool _refuseRead;

        public void RefuseNextRead() => _refuseRead = true;

        public ValueTask<bool> HasSessionAsync(CancellationToken cancellationToken)
        {
            OnSessionLookup?.Invoke();
            return SessionFailure is { } failure ? throw failure : ValueTask.FromResult(Session);
        }

        public ValueTask<string?> GetAsync(string name, CancellationToken cancellationToken)
        {
            if (GetFailure is not null)
                throw GetFailure;
            if (_refuseRead)
            {
                _refuseRead = false;
                throw new IOException("the grant token was rotated");
            }
            return ValueTask.FromResult(Values.TryGetValue(name, out var value) ? value : null);
        }

        public async ValueTask SetAsync(string name, string value, CancellationToken cancellationToken)
        {
            Calls.Add($"set {name}");
            if (SetDelay > TimeSpan.Zero)
                await Task.Delay(SetDelay, cancellationToken);
            if (SetFailure is not null)
                throw SetFailure;
            Values[name] = Rewrite?.Invoke(value) ?? value;
            if (SetFailsAfterWriting)
                throw new IOException("timed out");
            _refuseRead = RefuseNextReadAfterSet;
        }

        public CancellationTokenSource? CancelAfterSet { get; set; }

        public ValueTask GrantAsync(string prefix, CancellationToken cancellationToken)
        {
            CancelAfterSet?.Cancel();
            cancellationToken.ThrowIfCancellationRequested();
            Calls.Add($"grant {prefix}");
            return ValueTask.CompletedTask;
        }

        public ValueTask<bool> DeleteAsync(string name, CancellationToken cancellationToken)
        {
            Calls.Add($"delete {name}");
            if (DeleteFailure is not null)
                throw DeleteFailure;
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
    public async Task EnsureAsync_SessionLookupFails_KeepsTheFileKeyAsWithNoSession()
    {
        _vault.SessionFailure = new InvalidOperationException("cannot read the session record");

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);
        var first = _db.GetKey(Id)!.Nsec;
        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.NotNull(first);
        Assert.Equal(first, _db.GetKey(Id)!.Nsec);
        Assert.Empty(_vault.Calls);
        Assert.Empty(_errors);
    }

    [Fact]
    public async Task EnsureAsync_AnotherProcessMovesTheKeyAndTheStoreGoesAway_ReturnsTheKeyItHeld()
    {
        var made = await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);
        _vault.Session = true;
        _vault.OnSessionLookup = () =>
        {
            Assert.True(PhoneStore.MarkKeyInStore(_db, Id, made.Secret));
            _vault.GetFailure = new IOException("the dg daemon is not running");
        };

        var held = await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Equal(made.Secret, held.Secret);
        Assert.Equal(KeyStoreMode.Store, held.Mode);
        Assert.Equal(1, _db.GetKey(Id)!.InStore);
    }

    [Fact]
    public async Task EnsureAsync_AnotherProcessMovesTheKeyAndTheReadIsCanceled_Cancels()
    {
        var made = await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);
        _vault.Session = true;
        _vault.OnSessionLookup = () =>
        {
            Assert.True(PhoneStore.MarkKeyInStore(_db, Id, made.Secret));
            _vault.GetFailure = new OperationCanceledException();
        };

        await Assert.ThrowsAsync<OperationCanceledException>(async () =>
            await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken)
        );
    }

    [Fact]
    public async Task EnsureAsync_SessionLookupIsCanceled_Cancels()
    {
        _vault.SessionFailure = new OperationCanceledException();

        await Assert.ThrowsAsync<OperationCanceledException>(async () =>
            await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken)
        );

        Assert.Null(_db.GetKey(Id));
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

    private async Task<string> FileKeyAsync()
    {
        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);
        return _db.GetKey(Id)!.Nsec!;
    }

    [Fact]
    public async Task EnsureAsync_MovingAFileKeyAndTheReadBackIsRefused_NeverDeletesTheStoreValue()
    {
        var file = await FileKeyAsync();
        _vault.Session = true;
        _vault.RefuseNextReadAfterSet = true;

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.DoesNotContain(_vault.Calls, call => call.StartsWith("delete", StringComparison.Ordinal));
        Assert.Equal(file, _vault.Values[Name]);
        Assert.Equal(file, _db.GetKey(Id)!.Nsec);
    }

    [Fact]
    public async Task EnsureAsync_MakingANewKeyAndTheReadBackIsRefused_DeletesOnlyItsOwnValue()
    {
        _vault.Session = true;
        _vault.RefuseNextReadAfterSet = true;

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Equal([$"delete {Name}"], _vault.Calls.Where(static call => call.StartsWith("delete", StringComparison.Ordinal)));
        Assert.DoesNotContain(Name, _vault.Values.Keys);
        Assert.NotNull(_db.GetKey(Id)!.Nsec);
    }

    [Theory]
    [InlineData("different")]
    [InlineData("malformed")]
    public async Task EnsureAsync_StoreHoldsAnotherKey_WritesNothingKeepsTheFileKeyAndWarnsOnce(string kind)
    {
        var file = await FileKeyAsync();
        var other = kind == "malformed" ? "not-an-nsec" : Nip19.EncodeNsec(RandomNumberGenerator.GetBytes(32));
        _vault.Values[Name] = other;
        _vault.Session = true;

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);
        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.DoesNotContain(_vault.Calls, call => call.StartsWith("set", StringComparison.Ordinal));
        Assert.Equal(other, _vault.Values[Name]);
        Assert.Equal(file, _db.GetKey(Id)!.Nsec);
        Assert.Equal(0, _db.GetKey(Id)!.InStore);
        var warning = Assert.Single(_errors);
        Assert.DoesNotContain(file, warning, StringComparison.Ordinal);
        Assert.DoesNotContain(other, warning, StringComparison.Ordinal);
    }

    [Fact]
    public async Task EnsureAsync_StoreHoldsAnotherKeyAndBunWarnedBefore_PrintsNoLine()
    {
        await FileKeyAsync();
        _vault.Values[Name] = Nip19.EncodeNsec(RandomNumberGenerator.GetBytes(32));
        _vault.Session = true;
        _db.SetJson("key_conflict_warned", $"\"{Id}\"");

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Empty(_errors);
        Assert.Equal(0, _db.GetKey(Id)!.InStore);
    }

    [Fact]
    public async Task EnsureAsync_StoreHoldsAnotherKey_SavesTheKeyIdAsAJsonStringAndNoKeyMaterial()
    {
        await FileKeyAsync();
        _vault.Values[Name] = Nip19.EncodeNsec(RandomNumberGenerator.GetBytes(32));
        _vault.Session = true;

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Equal($"\"{Id}\"", _db.GetJson("key_conflict_warned"));
    }

    [Fact]
    public async Task EnsureAsync_StoreAlreadyHoldsTheSameKey_WritesNothingAndMovesTheRowToTheStore()
    {
        var file = await FileKeyAsync();
        _vault.Values[Name] = file;
        _vault.Session = true;

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.DoesNotContain(_vault.Calls, call => call.StartsWith("set", StringComparison.Ordinal));
        Assert.Null(_db.GetKey(Id)!.Nsec);
        Assert.Equal(1, _db.GetKey(Id)!.InStore);
    }

    [Fact]
    public async Task EnsureAsync_StoreCannotBeRead_WritesNothingAndKeepsTheFileKey()
    {
        var file = await FileKeyAsync();
        _vault.Session = true;
        _vault.GetFailure = new IOException("store down");

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.DoesNotContain(_vault.Calls, call => call.StartsWith("set", StringComparison.Ordinal));
        Assert.Equal(file, _db.GetKey(Id)!.Nsec);
        Assert.Single(_errors);
    }

    [Fact]
    public async Task EnsureAsync_NewKeyReachesTheStoreButTheReplyFails_RemovesItsOwnValue()
    {
        _vault.Session = true;
        _vault.SetFailsAfterWriting = true;

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.DoesNotContain(Name, _vault.Values.Keys);
        Assert.NotNull(_db.GetKey(Id)!.Nsec);
    }

    [Fact]
    public async Task EnsureAsync_StoreWriteLosesItsReplyAndTheCleanupFails_KeepsTheStoredKeyInTheFileAndTheNextCallMovesIt()
    {
        _vault.Session = true;
        _vault.SetFailsAfterWriting = true;
        _vault.DeleteFailure = new IOException("store down");

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Equal(_vault.Values[Name], _db.GetKey(Id)!.Nsec);
        _vault.SetFailsAfterWriting = false;
        _vault.DeleteFailure = null;
        _errors.Clear();

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Empty(_errors);
        Assert.Null(_db.GetKey(Id)!.Nsec);
        Assert.Equal(1, _db.GetKey(Id)!.InStore);
    }

    private async Task<string> CancelAfterStoreWriteAsync()
    {
        using var stop = new CancellationTokenSource();
        _vault.Session = true;
        _vault.CancelAfterSet = stop;
        await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => await _ensurer.EnsureAsync(Id, stop.Token));
        _vault.CancelAfterSet = null;
        _vault.Calls.Clear();
        Assert.Null(_db.GetKey(Id));
        return _vault.Values[Name];
    }

    [Fact]
    public async Task EnsureAsync_EarlierCallCanceledAfterTheStoreWrite_UsesTheStoredKey()
    {
        var stored = await CancelAfterStoreWriteAsync();

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Equal(stored, _vault.Values[Name]);
        Assert.DoesNotContain(_vault.Calls, static call => call.StartsWith("set", StringComparison.Ordinal));
        Assert.Equal(1, _db.GetKey(Id)!.InStore);
        Assert.Empty(_errors);
        Assert.Null(_db.GetJson("key_store_pending:" + Id));
    }

    [Fact]
    public async Task EnsureAsync_StoreReadFailsAfterACanceledCall_LeavesTheStoredKeyAndUsesAFileKey()
    {
        var stored = await CancelAfterStoreWriteAsync();
        _vault.RefuseNextRead();

        var made = await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Equal(KeyStoreMode.File, made.Mode);
        Assert.Equal(stored, _vault.Values[Name]);
        Assert.Empty(_vault.Calls);
        Assert.Single(_errors);
    }

    [Fact]
    public async Task EnsureAsync_FileKeyMadeAfterACanceledCall_NeverRemovesTheStoredKey()
    {
        var stored = await CancelAfterStoreWriteAsync();
        _vault.Session = false;
        var file = await FileKeyAsync();
        _vault.Session = true;

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.NotEqual(stored, file);
        Assert.Equal(stored, _vault.Values[Name]);
        Assert.Equal(file, _db.GetKey(Id)!.Nsec);
        Assert.Equal(0, _db.GetKey(Id)!.InStore);
        Assert.DoesNotContain(_vault.Calls, static call => call.StartsWith("delete", StringComparison.Ordinal));
        Assert.Single(_errors);
    }

    [Fact]
    public async Task EnsureAsync_UnfinishedMarkCannotBeCleared_KeepsTheKeyReadable()
    {
        _vault.Session = true;
        PhoneDbHarness.Execute(
            _db.Connection,
            "CREATE TRIGGER keep_mark BEFORE DELETE ON settings WHEN OLD.key LIKE 'key_store_pending:%' BEGIN SELECT RAISE(ABORT, 'busy'); END"
        );

        var made = await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Equal(made.Secret, (await _keys.LoadAsync(Id, TestContext.Current.CancellationToken))!.Secret);
    }

    [Fact]
    public async Task EnsureAsync_TwoEnsurersOnOneHome_MakeOneKey()
    {
        _vault.Session = true;
        _vault.SetDelay = TimeSpan.FromMilliseconds(40);
        var other = new KeyEnsurer(_db, _keys, _vault, _harness.Dir, _errors.Add, TimeSpan.FromSeconds(10));
        var token = TestContext.Current.CancellationToken;

        await Task.WhenAll(
            _ensurer.EnsureAsync(Id, token).AsTask(),
            other.EnsureAsync(Id, token).AsTask()
        );

        Assert.Single(_vault.Calls, static call => call.StartsWith("set", StringComparison.Ordinal));
        var loaded = await _keys.LoadAsync(Id, token);
        Assert.Equal(Nip19.DecodeNsec(_vault.Values[Name]), loaded!.Secret);
        Assert.Equal(1, _db.GetKey(Id)!.InStore);
    }

    [Fact]
    public async Task EnsureAsync_SessionAndAnotherProcessHoldsTheKeyLock_FailsWithTheBusyText()
    {
        _vault.Session = true;
        using var held = FileLock.TryAcquire(_harness.Dir, "number-key.lock");
        Assert.NotNull(held);

        var thrown = await Assert.ThrowsAsync<IOException>(async () =>
            await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken)
        );

        Assert.Equal("another dg process is making or moving the phone key; try again", thrown.Message);
        Assert.Empty(_vault.Calls);
        Assert.Null(_db.GetKey(Id));
    }

    [Fact]
    public async Task EnsureAsync_NoSessionNoKeyAndTheKeyLockIsHeld_FailsWithTheBusyText()
    {
        using var held = FileLock.TryAcquire(_harness.Dir, "number-key.lock");
        Assert.NotNull(held);

        var thrown = await Assert.ThrowsAsync<IOException>(async () =>
            await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken)
        );

        Assert.Equal("another dg process is making or moving the phone key; try again", thrown.Message);
        Assert.Null(_db.GetKey(Id));
    }

    [Fact]
    public async Task EnsureAsync_NoSessionFileKeyAndTheKeyLockIsHeld_ReturnsWithoutWaiting()
    {
        var file = await FileKeyAsync();
        using var held = FileLock.TryAcquire(_harness.Dir, "number-key.lock");
        Assert.NotNull(held);

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Equal(file, _db.GetKey(Id)!.Nsec);
    }

    [Fact]
    public async Task EnsureAsync_KeyAlreadyInTheStoreAndTheKeyLockIsHeld_ReturnsWithoutWaiting()
    {
        _vault.Session = true;
        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);
        using var held = FileLock.TryAcquire(_harness.Dir, "number-key.lock");
        Assert.NotNull(held);

        await _ensurer.EnsureAsync(Id, TestContext.Current.CancellationToken);

        Assert.Equal(1, _db.GetKey(Id)!.InStore);
    }
}

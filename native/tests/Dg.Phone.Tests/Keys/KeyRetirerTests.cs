using Dg.Phone.Crypto;
using Dg.Phone.Keys;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Keys;

public sealed class KeyRetirerTests : IDisposable
{
    private const string Id = "agent-ada";

    private static readonly string Name = KeyStore.CredentialName(Id);
    private static readonly string FileKey = Nip19.EncodeNsec([.. Enumerable.Repeat((byte)7, 32)]);

    private readonly PhoneDbHarness _harness = new();
    private readonly PhoneDb _db;
    private readonly FakeKeyVault _vault = new() { Session = true };
    private readonly KeyStore _keys;
    private readonly KeyEnsurer _ensurer;
    private readonly KeyRetirer _retirer;
    private long _applied = long.MaxValue;

    public KeyRetirerTests()
    {
        _db = _harness.Open();
        _keys = new KeyStore(_db, _vault);
        _ensurer = new KeyEnsurer(_db, _keys, _vault, _harness.Dir, null);
        _retirer = new KeyRetirer(_db, _keys, _vault, _harness.Dir);
    }

    public void Dispose()
    {
        _db.Dispose();
        _harness.Dispose();
    }

    private static CancellationToken Token => TestContext.Current.CancellationToken;

    private void PutFileKey(string id) => _db.PutKey(new KeyWrite(id, FileKey, 0));

    private ValueTask RetireAsync() => _retirer.RetireAsync((_, _) => ValueTask.FromResult(_applied), Token);

    private async Task RetireAfterAsync(long seconds)
    {
        await RetireAsync();
        _harness.Time.Seconds += seconds;
        await RetireAsync();
    }

    [Fact]
    public async Task RetireAsync_StoredKeyUnusedForNineDays_DeletesTheRowAndTheCredential()
    {
        await _ensurer.EnsureAsync(Id, Token);

        await RetireAfterAsync((9 * 24 * 60 * 60) - 1);
        Assert.NotNull(_db.GetKey(Id));
        Assert.Contains(Name, _vault.Values.Keys);

        _harness.Time.Seconds += 1;
        await RetireAsync();

        Assert.Null(_db.GetKey(Id));
        Assert.DoesNotContain(Name, _vault.Values.Keys);
        Assert.Null(PhoneStore.ReadUnfinishedKey(_db, Id));
    }

    [Fact]
    public async Task RetireAsync_FileKeyAndNoSession_DeletesTheRow()
    {
        _vault.Session = false;
        PutFileKey(Id);

        await RetireAfterAsync(PhoneDb.UnusedKeySeconds);

        Assert.Null(_db.GetKey(Id));
    }

    [Theory]
    [InlineData("INSERT INTO identities (handle, key_id, runtime) VALUES ('ada', 'agent-ada', 'claude')")]
    [InlineData("INSERT INTO contacts (npub, handle, relays, key_id, added_at, via) VALUES ('n', 'bob', '[]', 'agent-ada', 1, 'accept')")]
    [InlineData("INSERT INTO threads (id, handle, subject, key_id, created_at, via) VALUES ('t', 'ops', '', 'agent-ada', 1, 'new')")]
    [InlineData("INSERT INTO invites (secret, expires_at, as_name, key_id) VALUES ('s', 1, 'dg', 'agent-ada')")]
    [InlineData("INSERT INTO outbox (sha256, key_id, created_at) VALUES ('x', 'agent-ada', 1)")]
    [InlineData("INSERT INTO image_fetches (message_id, sender, key_id, x, ox, size, key, nonce, next_at, deadline) VALUES ('m', 's', 'agent-ada', 'x', 'o', 1, 'k', 'n', 1, 1)")]
    [InlineData("INSERT INTO settings (key, value) VALUES ('number_key', '\"agent-ada\"')")]
    public async Task RetireAsync_KeyThatSomethingUses_Stays(string use)
    {
        PutFileKey(Id);
        PhoneDbHarness.Seed(_db, use);

        await RetireAfterAsync(PhoneDb.UnusedKeyLimitSeconds * 2);

        Assert.NotNull(_db.GetKey(Id));
    }

    [Fact]
    public async Task RetireAsync_KeyThatIsNotOfAnAgent_Stays()
    {
        PutFileKey("work");

        await RetireAfterAsync(PhoneDb.UnusedKeySeconds * 2);

        Assert.NotNull(_db.GetKey("work"));
    }

    [Fact]
    public async Task RetireAsync_MachineDidNotApplyANewerRoster_KeepsTheKeyUntilItDoes()
    {
        PutFileKey(Id);
        var unusedSince = _harness.Time.Seconds;
        _applied = unusedSince - 1;

        await RetireAfterAsync(PhoneDb.UnusedKeySeconds * 2);
        Assert.NotNull(_db.GetKey(Id));

        _applied = unusedSince;
        await RetireAsync();
        Assert.Null(_db.GetKey(Id));
    }

    [Fact]
    public async Task RetireAsync_MachineNeverAnswers_DeletesTheKeyAfterThirtyDays()
    {
        PutFileKey(Id);
        _applied = 0;

        await RetireAfterAsync((30 * 24 * 60 * 60) - 1);
        Assert.NotNull(_db.GetKey(Id));

        _harness.Time.Seconds += 1;
        await RetireAsync();
        Assert.Null(_db.GetKey(Id));
    }

    [Fact]
    public async Task RetireAsync_AgentThatCameBack_WaitsNineDaysAgain()
    {
        PutFileKey(Id);
        await RetireAfterAsync(PhoneDb.UnusedKeySeconds - 60);
        _db.PutIdentity("ada", Id, "claude");
        _db.RemoveIdentity("ada");

        await RetireAfterAsync(120);
        Assert.NotNull(_db.GetKey(Id));

        await RetireAfterAsync(PhoneDb.UnusedKeySeconds);
        Assert.Null(_db.GetKey(Id));
    }

    [Fact]
    public async Task RetireAsync_StoredKeyAndNoSession_KeepsItForALaterCall()
    {
        await _ensurer.EnsureAsync(Id, Token);
        _vault.Session = false;

        await RetireAfterAsync(PhoneDb.UnusedKeySeconds);
        Assert.NotNull(_db.GetKey(Id));

        _vault.Session = true;
        await RetireAsync();
        Assert.Null(_db.GetKey(Id));
    }

    [Fact]
    public async Task RetireAsync_CredentialCannotBeDeleted_KeepsAReadableKeyAndTriesAgain()
    {
        var made = await _ensurer.EnsureAsync(Id, Token);
        _vault.DeleteFailure = new IOException("daemon gone");

        await RetireAfterAsync(PhoneDb.UnusedKeySeconds);

        Assert.Equal(made.Secret, (await _keys.LoadAsync(Id, Token))!.Secret);
        _vault.DeleteFailure = null;
        await RetireAsync();
        Assert.Null(_db.GetKey(Id));
        Assert.Empty(_vault.Values);
    }

    [Fact]
    public async Task RetireAsync_KeyUsedAgainDuringTheRun_Stays()
    {
        await _ensurer.EnsureAsync(Id, Token);
        await RetireAsync();
        _harness.Time.Seconds += PhoneDb.UnusedKeySeconds;
        _vault.OnSessionLookup = () => _db.PutIdentity("ada", Id, "claude");

        await RetireAsync();

        Assert.NotNull(_db.GetKey(Id));
        Assert.Contains(Name, _vault.Values.Keys);
    }

    private async Task<string> StopAfterTheRowDeleteAsync()
    {
        var made = await _ensurer.EnsureAsync(Id, Token);
        Assert.True(_db.RemoveUnusedKey(Id, made.ToEntry(Id).Pub));
        return _vault.Values[Name];
    }

    [Fact]
    public async Task RetireAsync_StoppedAfterTheRowDelete_DeletesTheCredentialOnTheNextRun()
    {
        await StopAfterTheRowDeleteAsync();

        await RetireAsync();

        Assert.Empty(_vault.Values);
        Assert.Null(PhoneStore.ReadUnfinishedKey(_db, Id));
        Assert.Empty(_db.RetiringKeys());
    }

    [Fact]
    public async Task RetireAsync_StoppedAfterTheRowDeleteAndNoSession_DeletesWithALaterSession()
    {
        await StopAfterTheRowDeleteAsync();
        _vault.Session = false;

        await RetireAsync();
        Assert.Contains(Name, _vault.Values.Keys);

        _vault.Session = true;
        await RetireAsync();
        Assert.Empty(_vault.Values);
    }

    [Fact]
    public async Task RetireAsync_AgentThatCameBackAfterAStop_KeepsItsCredential()
    {
        var held = await StopAfterTheRowDeleteAsync();
        await _ensurer.EnsureAsync(Id, Token);

        await RetireAsync();

        Assert.Equal(held, _vault.Values[Name]);
        Assert.Empty(_db.RetiringKeys());
    }

    [Fact]
    public async Task RetireAsync_NewFileKeyAfterAStop_DeletesTheOldCredential()
    {
        await StopAfterTheRowDeleteAsync();
        PutFileKey(Id);

        await RetireAsync();

        Assert.Empty(_vault.Values);
        Assert.NotNull(_db.GetKey(Id));
    }

    [Fact]
    public async Task RetireAsync_CredentialWithAnotherKey_StaysAfterAStop()
    {
        await StopAfterTheRowDeleteAsync();
        _vault.Values[Name] = FileKey;

        await RetireAsync();

        Assert.Equal(FileKey, _vault.Values[Name]);
        Assert.Empty(_db.RetiringKeys());
    }

    private bool DatabaseFilesHold(string text)
    {
        var needle = System.Text.Encoding.ASCII.GetBytes(text);
        foreach (var path in (string[])[_harness.DbPath, _harness.DbPath + "-wal"])
        {
            if (!File.Exists(path))
                continue;
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            using var copy = new MemoryStream();
            stream.CopyTo(copy);
            if (copy.ToArray().AsSpan().IndexOf(needle) >= 0)
                return true;
        }
        return false;
    }

    [Fact]
    public async Task RetireAsync_FileKey_LeavesNoSecretInTheDatabaseOrItsLog()
    {
        _vault.Session = false;
        PutFileKey(Id);
        Assert.True(DatabaseFilesHold(FileKey));

        await RetireAfterAsync(PhoneDb.UnusedKeySeconds);

        Assert.False(DatabaseFilesHold(FileKey));
    }

    [Fact]
    public async Task RetireAsync_ReaderHoldsTheLog_ReturnsAndALaterRetryRemovesTheSecret()
    {
        _vault.Session = false;
        PutFileKey(Id);
        await RetireAsync();
        _harness.Time.Seconds += PhoneDb.UnusedKeySeconds;
        using var reader = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={_harness.DbPath};Pooling=False");
        reader.Open();
        PhoneDbHarness.Execute(reader, "BEGIN");
        using (var read = reader.CreateCommand())
        {
            read.CommandText = "SELECT COUNT(*) FROM keys";
            read.ExecuteScalar();
        }

        await RetireAsync();

        Assert.Null(_db.GetKey(Id));
        Assert.NotNull(_db.GetJson("key_checkpoint_pending"));
        PhoneDbHarness.Execute(reader, "COMMIT");
        Assert.True(PhoneStore.RetryPendingCheckpoint(_db));
        Assert.False(DatabaseFilesHold(FileKey));
    }
}

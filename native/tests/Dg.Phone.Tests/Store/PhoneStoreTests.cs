using Dg.Phone.Crypto;
using Dg.Phone.Store;
using Dg.Phone.Tests.Receive;

namespace Dg.Phone.Tests.Store;

public sealed class PhoneStoreTests : IDisposable
{
    private const long Start = PhoneDbHarness.Start;

    private readonly PhoneDbHarness _harness = new();
    private readonly PhoneDb _db;

    public PhoneStoreTests()
    {
        _db = _harness.Open();
        PhoneDbHarness.SeedKey(_db, "default");
    }

    public void Dispose()
    {
        _db.Dispose();
        _harness.Dispose();
    }

    private static ContactRecord Contact(string handle, params string[] relays) =>
        new($"npub1{handle}", handle, relays, "default", Start, "accept", null, null, null);

    private void SeedInvite(string secret, long expiresAt, string relays) =>
        PhoneDbHarness.Seed(
            _db,
            "INSERT INTO invites (secret, expires_at, as_name, name, key_id, relays) VALUES ($s, $at, 'dg', NULL, 'default', $relays)",
            ("$s", secret),
            ("$at", expiresAt),
            ("$relays", relays)
        );

    [Fact]
    public void Defaults_NothingSaved_GiveTheNeutralSelfNameAndThePublicRelays()
    {
        Assert.Null(PhoneStore.ReadNumber(_db));
        Assert.Equal(PhoneStore.FallbackSelfName, PhoneStore.ResolvedSelfName(_db));
        Assert.Equal(
            ["wss://relay.damus.io", "wss://nos.lol", "wss://relay.primal.net"],
            PhoneStore.ReadRelays(_db)
        );
        Assert.Equal("default", PhoneStore.NumberKeyId(_db));
        Assert.Equal("\"default\"", _db.GetJson("number_key"));
        Assert.Equal(0, PhoneStore.ReadCursor(_db));
        Assert.Equal(0, PhoneStore.ReadAdmissionEpoch(_db));
        Assert.Null(PhoneStore.ReadPublishConfirm(_db));
    }

    [Fact]
    public void ReadNumber_SavedRecord_RoundTripsWithAndWithoutRotation()
    {
        _db.SetJson("number", """{"secret":"ab","as":"agent","rotatedAt":1799999999}""");
        Assert.Equal(new NumberRecord("ab", "agent", 1799999999), PhoneStore.ReadNumber(_db));
        Assert.Equal("agent", PhoneStore.ResolvedSelfName(_db));

        _db.SetJson("number", """{"secret":"cd","as":"other"}""");
        Assert.Equal(new NumberRecord("cd", "other", null), PhoneStore.ReadNumber(_db));
    }

    [Theory]
    [InlineData("""{"as":"agent"}""")]
    [InlineData("""{"secret":7,"as":"agent"}""")]
    [InlineData("""{"secret":null,"as":"agent"}""")]
    public void ReadNumber_RowWithoutAStringSecret_HasANullSecret(string json)
    {
        _db.SetJson("number", json);

        var number = PhoneStore.ReadNumber(_db);

        Assert.Null(number!.Secret);
        Assert.Equal("agent", number.As);
    }

    [Fact]
    public void ReadNumber_RotatedAtThatIsNotAnInteger_IsLeftOutInsteadOfThrowing()
    {
        _db.SetJson("number", """{"secret":"ab","as":"agent","rotatedAt":1.5}""");

        Assert.Null(PhoneStore.ReadNumber(_db)!.RotatedAt);
    }

    [Fact]
    public void ReadRelays_CustomList_RoundTrips()
    {
        _db.SetJson("relays", """["wss://a.example","wss://b.example"]""");

        Assert.Equal(["wss://a.example", "wss://b.example"], PhoneStore.ReadRelays(_db));
    }

    [Fact]
    public void NumberKeyId_Saved_ReturnsTheKeyId()
    {
        _db.SetJson("number_key", "\"work\"");

        Assert.Equal("work", PhoneStore.NumberKeyId(_db));
    }

    [Fact]
    public void SubscriptionRelays_SavedInviteAndContactRelays_AreMergedWithoutRepeats()
    {
        _db.SetJson("relays", """["wss://saved.example","wss://shared.example"]""");
        SeedInvite("live", Start + 100, """["wss://invite.example","wss://shared.example"]""");
        SeedInvite("gone", Start - 1, """["wss://expired.example"]""");
        PhoneStore.AddContact(
            _db,
            Contact("alice", "wss://contact.example", "wss://saved.example")
        );

        Assert.Equal(
            [
                "wss://saved.example",
                "wss://shared.example",
                "wss://invite.example",
                "wss://contact.example",
            ],
            PhoneStore.SubscriptionRelays(_db)
        );
    }

    [Fact]
    public void Contacts_AddedRecord_RoundTripsAndIsFoundByHandleOrNpub()
    {
        var record = Contact("alice", "wss://one", "wss://two") with
        {
            OriginNpub = "npub1hub",
            Runtime = "claude",
        };
        PhoneStore.AddContact(_db, record);

        Assert.Equivalent(record, PhoneStore.FindContactByHandle(_db, "alice"));
        Assert.Equivalent(record, PhoneStore.FindContactByNpub(_db, "npub1alice"));
        Assert.Single(PhoneStore.ListContacts(_db));
        Assert.Null(PhoneStore.FindContactByHandle(_db, "bob"));
    }

    [Fact]
    public void ContactRelays_ContactWithNoRelays_FallsBackToTheSavedList()
    {
        PhoneStore.AddContact(_db, Contact("alice"));
        PhoneStore.AddContact(_db, Contact("bob", "wss://bob.example"));
        _db.SetJson("relays", """["wss://own.example"]""");

        Assert.Equal(["wss://own.example"], PhoneStore.ContactRelays(_db, "npub1alice"));
        Assert.Equal(["wss://bob.example"], PhoneStore.ContactRelays(_db, "npub1bob"));
        Assert.Equal(["wss://own.example"], PhoneStore.ContactRelays(_db, "npub1stranger"));
    }

    [Fact]
    public void NextFreeHandle_TakenBase_SuggestsBaseThenNumberedSuffixes()
    {
        Assert.Equal("alice", PhoneStore.NextFreeHandle(_db, "alice"));
        PhoneStore.AddContact(_db, Contact("alice"));
        Assert.Equal("alice-2", PhoneStore.NextFreeHandle(_db, "alice"));
        PhoneStore.AddContact(_db, Contact("alice-2"));
        Assert.Equal("alice-3", PhoneStore.NextFreeHandle(_db, "alice"));
    }

    [Fact]
    public void InsertNewContact_TakenHandle_ReturnsFalseAndKeepsTheFirst()
    {
        Assert.True(PhoneStore.InsertNewContact(_db, Contact("alice")));
        Assert.False(
            PhoneStore.InsertNewContact(_db, Contact("alice") with { Npub = "npub1other" })
        );
        Assert.Equal("npub1alice", PhoneStore.FindContactByHandle(_db, "alice")!.Npub);
    }

    [Fact]
    public void RemoveContact_KnownHandle_DeletesItAndBumpsTheAdmissionEpoch()
    {
        PhoneStore.AddContact(_db, Contact("alice"));

        var removed = PhoneStore.RemoveContact(_db, "alice");

        Assert.Equal("npub1alice", removed.Npub);
        Assert.Null(PhoneStore.FindContactByHandle(_db, "alice"));
        Assert.Equal(1, PhoneStore.ReadAdmissionEpoch(_db));
    }

    [Fact]
    public void RemoveContact_UnknownHandle_FailsNamingIt()
    {
        var thrown = Assert.Throws<PhoneStoreException>(() =>
            PhoneStore.RemoveContact(_db, "ghost")
        );

        Assert.Equal("no contact +ghost", thrown.Message);
    }

    [Fact]
    public void RemoveContact_GroupHandle_SaysGroupsHaveNoRemoveVerb()
    {
        var thrown = Assert.Throws<PhoneStoreException>(() =>
            PhoneStore.RemoveContact(_db, "#crew")
        );

        Assert.Contains("groups have no remove verb", thrown.Message);
    }

    [Fact]
    public void SetContactKeyId_KnownContact_MovesItToTheKey()
    {
        PhoneDbHarness.SeedKey(_db, "work");
        PhoneStore.AddContact(_db, Contact("alice"));

        PhoneStore.SetContactKeyId(_db, "npub1alice", "work");

        Assert.Equal("work", PhoneStore.FindContactByNpub(_db, "npub1alice")!.KeyId);
    }

    [Fact]
    public void LiveInvites_Rows_ParseTheirRelaysAndTreatBadJsonAsNone()
    {
        SeedInvite("good", Start + 10, """["wss://a","wss://b"]""");
        SeedInvite("mixed", Start + 20, """["wss://c",7,null]""");
        SeedInvite("broken", Start + 30, "{not json");
        SeedInvite("object", Start + 40, "{}");

        var invites = PhoneStore.LiveInvites(_db);

        Assert.Equal(["good", "mixed", "broken", "object"], invites.Select(i => i.Secret));
        Assert.Equal(["wss://a", "wss://b"], invites[0].Relays);
        Assert.Equal(["wss://c"], invites[1].Relays);
        Assert.Empty(invites[2].Relays);
        Assert.Empty(invites[3].Relays);
    }

    [Fact]
    public void ConsumeInvite_LiveInvite_ConsumesOnceAndBumpsTheEpochOnlyThen()
    {
        SeedInvite("live", Start + 10, "[]");

        Assert.True(PhoneStore.ConsumeInvite(_db, "live"));
        Assert.Equal(1, PhoneStore.ReadAdmissionEpoch(_db));
        Assert.False(PhoneStore.ConsumeInvite(_db, "live"));
        Assert.Equal(1, PhoneStore.ReadAdmissionEpoch(_db));
    }

    [Fact]
    public void WriteCursor_Value_RoundTrips()
    {
        PhoneStore.WriteCursor(_db, Start - 7);

        Assert.Equal(Start - 7, PhoneStore.ReadCursor(_db));
    }

    [Fact]
    public void Flags_UnsetOrNotBoolean_FollowTheBunDefaults()
    {
        Assert.False(PhoneStore.ReadFilesOn(_db));
        Assert.True(PhoneStore.ReadPresenceOn(_db));
        Assert.True(PhoneStore.ReadRosterOn(_db));

        _db.SetJson("files", "true");
        _db.SetJson("presence", "false");
        _db.SetJson("roster", "\"off\"");

        Assert.True(PhoneStore.ReadFilesOn(_db));
        Assert.False(PhoneStore.ReadPresenceOn(_db));
        Assert.True(PhoneStore.ReadRosterOn(_db));
    }

    [Theory]
    [InlineData("2500", 2500.0)]
    [InlineData("2500.5", 2500.5)]
    [InlineData("\"2500\"", null)]
    [InlineData("1e999", null)]
    [InlineData("null", null)]
    public void ReadPublishConfirm_StoredValue_IsReturnedOnlyWhenItIsAFiniteNumber(
        string json,
        double? expected
    )
    {
        _db.SetJson(PhoneStore.PublishConfirmSetting, json);

        Assert.Equal(expected, PhoneStore.ReadPublishConfirm(_db));
    }

    [Fact]
    public void NotePhoneDrift_SameTokenTwice_AddsOneNotice()
    {
        PhoneStore.NotePhoneDrift(_db, "keys:abc", "key changed", Start);
        PhoneStore.NotePhoneDrift(_db, "keys:abc", "key changed", Start + 1);
        PhoneStore.NotePhoneDrift(_db, "keys:def", "key changed", Start + 2);

        Assert.Equal(2, Notices().Count);
    }

    [Fact]
    public void AddPhoneNotice_Text_StoresAnUnreadLocalRowFromThePhoneSender()
    {
        PhoneStore.AddPhoneNotice(_db, "listener binary changed", Start);

        var notice = Assert.Single(Notices());
        Assert.Matches($"^phone-notice-{Start}-[0-9a-f]{{8}}$", notice.Id);
        Assert.Equal((PhoneDb.SystemSender, PhoneDb.SystemSender), (notice.Sender, notice.Contact));
        Assert.Equal("listener binary changed", notice.Text);
        Assert.Null(notice.ReadAt);
        Assert.Null(_db.NextDeliverable(5));
    }

    [Fact]
    public void PubkeyHex_ValidNpub_ReturnsTheHexKey()
    {
        var key = new byte[32];
        key[31] = 7;

        Assert.Equal(Convert.ToHexStringLower(key), PhoneStore.PubkeyHex(Nip19.EncodeNpub(key)));
    }

    [Fact]
    public void PubkeyHex_MalformedNpub_FailsCleanlyInsteadOfThrowingADecodeError()
    {
        var thrown = Assert.Throws<PhoneStoreException>(() => PhoneStore.PubkeyHex("npub1broken"));

        Assert.Equal("contact must be an npub, got \"npub1broken\"", thrown.Message);
    }

    private List<MessageRow> Notices()
    {
        using var command = _db.Connection.CreateCommand();
        command.CommandText = "SELECT id FROM messages WHERE sender = 'phone' ORDER BY id";
        using var reader = command.ExecuteReader();
        List<MessageRow> rows = [];
        while (reader.Read())
            rows.Add(_db.GetMessage(reader.GetString(0))!);
        return rows;
    }

    [Fact]
    public void MarkKeyInStore_FileKey_LeavesTheNsecInNeitherTheDatabaseNorTheWal()
    {
        var secret = Person.New().Secret;
        var nsec = Nip19.EncodeNsec(secret);
        _db.PutKey(new KeyWrite("moved", nsec, 0));

        Assert.True(PhoneStore.MarkKeyInStore(_db, "moved", secret));

        AssertNoBytes(nsec);
    }

    private void AssertNoBytes(string text)
    {
        foreach (var path in new[] { _harness.DbPath, _harness.DbPath + "-wal" })
        {
            if (!File.Exists(path))
                continue;
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var copy = new MemoryStream();
            stream.CopyTo(copy);
            Assert.Equal(-1, copy.GetBuffer().AsSpan(0, (int)copy.Length).IndexOf(System.Text.Encoding.ASCII.GetBytes(text)));
        }
    }

    [Fact]
    public void CheckpointTruncate_ReaderHoldsASnapshot_ReportsItDidNotFinishAndSucceedsAfterwards()
    {
        _db.SetJson("k", "1");
        using var reader = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={_harness.DbPath};Pooling=False");
        reader.Open();
        PhoneDbHarness.Execute(reader, "BEGIN");
        using (var read = reader.CreateCommand())
        {
            read.CommandText = "SELECT COUNT(*) FROM settings";
            read.ExecuteScalar();
        }
        _db.SetJson("k", "2");

        Assert.False(_db.CheckpointTruncate());

        PhoneDbHarness.Execute(reader, "COMMIT");
        Assert.True(_db.CheckpointTruncate());
    }

    [Fact]
    public void MarkKeyInStore_CheckpointIsBusy_SavesAPendingMarkAndTheRetryClearsTheWal()
    {
        var secret = Person.New().Secret;
        var nsec = Nip19.EncodeNsec(secret);
        _db.PutKey(new KeyWrite("moved", nsec, 0));
        using var reader = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={_harness.DbPath};Pooling=False");
        reader.Open();
        PhoneDbHarness.Execute(reader, "BEGIN");
        using (var read = reader.CreateCommand())
        {
            read.CommandText = "SELECT COUNT(*) FROM keys";
            read.ExecuteScalar();
        }

        Assert.True(PhoneStore.MarkKeyInStore(_db, "moved", secret));

        Assert.NotNull(_db.GetJson("key_checkpoint_pending"));
        Assert.Null(_db.GetKey("moved")!.Nsec);
        Assert.False(PhoneStore.RetryPendingCheckpoint(_db));
        Assert.NotNull(_db.GetJson("key_checkpoint_pending"));
        PhoneDbHarness.Execute(reader, "COMMIT");
        Assert.True(PhoneStore.RetryPendingCheckpoint(_db));
        Assert.Null(_db.GetJson("key_checkpoint_pending"));
        AssertNoBytes(nsec);
    }

    [Fact]
    public void RetryPendingCheckpoint_AnotherProcessWritesBeforeTheEnd_ReturnsAtOnceAndKeepsTheMark()
    {
        _db.SetJson("key_checkpoint_pending", "\"first\"");
        using var writer = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={_harness.DbPath};Pooling=False");
        writer.Open();
        var started = System.Diagnostics.Stopwatch.GetTimestamp();

        var done = PhoneStore.RetryPendingCheckpoint(
            _db,
            wait: false,
            afterCheckpoint: () => PhoneDbHarness.Execute(writer, "BEGIN IMMEDIATE")
        );

        Assert.False(done);
        Assert.InRange(System.Diagnostics.Stopwatch.GetElapsedTime(started).TotalMilliseconds, 0, 1_000);
        Assert.NotNull(_db.GetJson("key_checkpoint_pending"));
        PhoneDbHarness.Execute(writer, "ROLLBACK");
        Assert.True(PhoneStore.RetryPendingCheckpoint(_db));
        Assert.Null(_db.GetJson("key_checkpoint_pending"));
    }

    [Fact]
    public void DeleteJson_ValueDiffers_KeepsTheRow()
    {
        _db.SetJson("key_checkpoint_pending", "\"b\"");

        _db.DeleteJson("key_checkpoint_pending", "\"a\"");

        Assert.Equal("\"b\"", _db.GetJson("key_checkpoint_pending"));
        _db.DeleteJson("key_checkpoint_pending", "\"b\"");
        Assert.Null(_db.GetJson("key_checkpoint_pending"));
    }

    [Fact]
    public void MarkKeyInStore_TwoMoves_SaveDifferentGenerations()
    {
        var first = Person.New().Secret;
        var second = Person.New().Secret;
        _db.PutKey(new KeyWrite("one", Nip19.EncodeNsec(first), 0));
        _db.PutKey(new KeyWrite("two", Nip19.EncodeNsec(second), 0));
        using var reader = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={_harness.DbPath};Pooling=False");
        reader.Open();
        PhoneDbHarness.Execute(reader, "BEGIN");
        using (var read = reader.CreateCommand())
        {
            read.CommandText = "SELECT COUNT(*) FROM keys";
            read.ExecuteScalar();
        }

        PhoneStore.MarkKeyInStore(_db, "one", first);
        var generation = _db.GetJson("key_checkpoint_pending");
        PhoneStore.MarkKeyInStore(_db, "two", second);

        Assert.NotEqual(generation, _db.GetJson("key_checkpoint_pending"));
        PhoneDbHarness.Execute(reader, "COMMIT");
    }

    [Fact]
    public void MarkKeyInStore_FileKeyInUpperCaseBech32_ClearsTheFileCopy()
    {
        var secret = Person.New().Secret;
        _db.PutKey(new KeyWrite("moved", Nip19.EncodeNsec(secret).ToUpperInvariant(), 0));

        Assert.True(PhoneStore.MarkKeyInStore(_db, "moved", secret));

        Assert.Null(_db.GetKey("moved")!.Nsec);
    }

    [Fact]
    public void RetryPendingCheckpoint_NothingPending_ReportsTrueAndDoesNotTouchTheWal()
    {
        Assert.True(PhoneStore.RetryPendingCheckpoint(_db));
        Assert.Null(_db.GetJson("key_checkpoint_pending"));
    }
}

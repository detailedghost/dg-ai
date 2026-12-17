using System.Security.Cryptography;
using System.Text;
using Dg.Core.Credentials;
using Dg.Daemon.Crypto;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.Rig;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Credentials;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class CredentialsDbTests : IDisposable
{
    private const string Value = "fixture-frame-credential-4e8a1c";

    private readonly StoreHome _home = new();

    public void Dispose()
    {
        SqliteConnection.ClearAllPools();
        _home.Dispose();
    }

    private CredentialsRig Open() => CredentialsRig.Open(_home);

    [Fact]
    public void Open_MissingFile_CreatesItAtMode0600AndRecordsVersionOne()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX modes");
        using var rig = Open();

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(rig.DbPath));
        using var raw = RawDb.Open(rig.DbPath);
        Assert.Equal(1, RawDb.Count(raw, "PRAGMA user_version"));
        Assert.Equal(["credential_grants", "credentials", "crypto_meta"], RawDb.Tables(raw));
    }

    [Fact]
    public void Open_ExistingFileWithLooseMode_TightensItTo0600()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX modes");
        Directory.CreateDirectory(_home.Paths.DaemonDir);
        File.WriteAllBytes(_home.Paths.CredentialsDbPath, []);
        File.SetUnixFileMode(_home.Paths.CredentialsDbPath, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead | UnixFileMode.OtherRead);

        using var rig = Open();

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(rig.DbPath));
    }

    [Fact]
    public void Open_FreshFile_UsesStrictTablesWithTheBunCheckConstraints()
    {
        using var rig = Open();
        using var raw = RawDb.Open(rig.DbPath, readOnly: false);

        var strict = RawDb.Rows(raw, "SELECT name, strict FROM pragma_table_list WHERE schema = 'main' AND name IN ('credentials','credential_grants','crypto_meta') ORDER BY name");

        Assert.All(strict, row => Assert.Equal("n:1", row["strict"]));
        Assert.Equal(3, strict.Count);
        AssertCheckRefuses(raw, $"INSERT INTO credentials VALUES ('{new string('a', 129)}', x'00', x'{new string('0', 24)}', x'{new string('0', 32)}', '{{}}', 't', 't')");
        AssertCheckRefuses(raw, $"INSERT INTO credentials VALUES ('', x'00', x'{new string('0', 24)}', x'{new string('0', 32)}', '{{}}', 't', 't')");
        AssertCheckRefuses(raw, $"INSERT INTO credentials VALUES ('a/b', x'00', x'{new string('0', 22)}', x'{new string('0', 32)}', '{{}}', 't', 't')");
        AssertCheckRefuses(raw, $"INSERT INTO credentials VALUES ('a/b', x'00', x'{new string('0', 24)}', x'{new string('0', 30)}', '{{}}', 't', 't')");
        AssertCheckRefuses(raw, $"INSERT INTO credential_grants VALUES ('{new string('a', 65)}', '{new string('0', 64)}', 't', NULL)");
        AssertCheckRefuses(raw, $"INSERT INTO credential_grants VALUES ('a', '{new string('0', 63)}', 't', NULL)");
    }

    [Fact]
    public void Open_FileWithANewerUserVersion_RefusesWithTheForwardOnlyText()
    {
        using (var first = Open())
        {
        }
        SqliteConnection.ClearAllPools();
        using (var raw = RawDb.Open(_home.Paths.CredentialsDbPath, readOnly: false))
            RawDb.Run(raw, "PRAGMA user_version = 2");
        var kek = ReadDaemonMeta();

        var thrown = Assert.Throws<ForwardOnlyVersionException>(() => CredentialsRig.OpenAgainst(_home, kek));

        Assert.Equal(ForwardOnlyVersionException.Format(2, 1), thrown.Message);
    }

    [Fact]
    public void Open_FileFencedAtTheOldVersionPlus1000_RefusesWithTheForwardOnlyTextAndChangesNoByte()
    {
        using (var first = Open())
        {
        }
        SqliteConnection.ClearAllPools();
        using (var raw = RawDb.Open(_home.Paths.CredentialsDbPath, readOnly: false))
            RawDb.Run(raw, "PRAGMA user_version = 1001");
        SqliteConnection.ClearAllPools();
        var kek = ReadDaemonMeta();
        var before = SHA256.HashData(File.ReadAllBytes(_home.Paths.CredentialsDbPath));

        var thrown = Assert.Throws<ForwardOnlyVersionException>(() => CredentialsRig.OpenAgainst(_home, kek));

        Assert.Equal(
            "database schema user_version 1001 is newer than this binary's supported version 1 \u2014 refusing to open a database written by a newer build",
            thrown.Message
        );
        SqliteConnection.ClearAllPools();
        Assert.Equal(before, SHA256.HashData(File.ReadAllBytes(_home.Paths.CredentialsDbPath)));
    }

    [Fact]
    public void Open_FreshFile_GetsItsOwnDataKeyThatDiffersFromTheDaemonOne()
    {
        using var rig = Open();

        using var raw = RawDb.Open(rig.DbPath);
        var row = Assert.Single(RawDb.Rows(raw, "SELECT format_version, key_id, key_source FROM crypto_meta"));
        var daemon = rig.Daemon!.Opened.Meta;
        Assert.Equal("s:" + daemon.KeyId, row["key_id"]);
        Assert.Equal("s:" + daemon.KeySource, row["key_source"]);
        Assert.NotEqual(Convert.ToBase64String(daemon.WrappedDataKey), Convert.ToBase64String((byte[])RawDb.Scalar(raw, "SELECT wrapped_data_key FROM crypto_meta")!));
    }

    [Fact]
    public void Set_Value_StoresItEncryptedUnderTheNamedAad()
    {
        using var rig = Open();
        rig.Set("Consumer/Example", Value, CredentialsRig.MetaOf("""{"provider":"example"}"""));

        using var raw = RawDb.Open(rig.DbPath);
        var row = Assert.Single(RawDb.Rows(raw, "SELECT name, value_ciphertext, value_iv, value_tag, meta_json FROM credentials"));
        Assert.Equal("s:consumer/example", row["name"]);
        Assert.Equal("""s:{"provider":"example"}""", row["meta_json"]);
        var aad = Encoding.UTF8.GetBytes($$"""{"d":"credentials.value","s":"credentials","r":"consumer/example","v":{{rig.FormatVersion()}}}""");
        Assert.Equal(aad, Aad.Build("credentials.value", "credentials", "consumer/example", rig.FormatVersion()));
        using var box = new CipherBox(rig.DataKey(), SystemRandomSource.Instance);
        var text = box.DecryptText(Blob(row, "value_ciphertext"), Blob(row, "value_iv"), Blob(row, "value_tag"), aad);
        Assert.Equal(Value, text);
        Assert.Equal(12, Blob(row, "value_iv").Length);
        Assert.Equal(16, Blob(row, "value_tag").Length);
    }

    [Fact]
    public void Set_Value_LeavesNoPlaintextInTheDatabaseFiles()
    {
        using var rig = Open();
        rig.Set("a/b", Value);
        SqliteConnection.ClearAllPools();

        foreach (var file in new[] { rig.DbPath, rig.DbPath + "-wal", rig.DbPath + "-shm" }.Where(File.Exists))
            Assert.False(SharedFile.ReadAllBytes(file).AsSpan().IndexOf(Encoding.UTF8.GetBytes(Value)) >= 0, file);
    }

    [Fact]
    public void Set_SameNameTwice_KeepsCreatedAtOnTheRowAndMovesUpdatedAt()
    {
        using var rig = Open();
        rig.Set("a/b", Value, at: TestStates.Epoch);
        rig.Set("a/b", Value + "-again", at: TestStates.Epoch.AddSeconds(5));

        using var raw = RawDb.Open(rig.DbPath);
        var row = Assert.Single(RawDb.Rows(raw, "SELECT created_at, updated_at FROM credentials"));
        Assert.Equal("s:2026-03-14T09:00:00.000Z", row["created_at"]);
        Assert.Equal("s:2026-03-14T09:00:05.000Z", row["updated_at"]);
        Assert.Equal(Value + "-again", rig.Get("a/b")!.Value.Reveal());
    }

    [Fact]
    public void Get_StoredName_ReturnsValueMetaAndUpdatedAt()
    {
        using var rig = Open();
        rig.Set("a/b", Value, CredentialsRig.MetaOf("""{"provider":"example","scopes":["x"]}"""));

        var record = rig.Get("A/B")!;

        Assert.Equal(Value, record.Value.Reveal());
        Assert.Equal("""{"provider":"example","scopes":["x"]}""", Encoding.UTF8.GetString(Dg.Core.Json.JsJson.Stringify(record.Meta)));
        Assert.Equal("2026-03-14T09:00:00.000Z", record.UpdatedAt);
    }

    [Fact]
    public void Get_AbsentName_ReturnsNull()
    {
        using var rig = Open();

        Assert.Null(rig.Get("a/missing"));
    }

    [Fact]
    public void Get_RowMovedUnderAnotherName_FailsToDecrypt()
    {
        using var rig = Open();
        rig.Set("a/b", Value);
        using (var raw = RawDb.Open(rig.DbPath, readOnly: false))
            RawDb.Run(raw, "UPDATE credentials SET name = 'a/c'");

        Assert.Equal(Dg.Daemon.Crypto.CipherBox.AuthenticationFailed, Assert.Throws<EnvelopeException>(() => rig.Get("a/c")).Message);
    }

    [Fact]
    public void List_Entries_AreSortedByNameAndCarryNoValue()
    {
        using var rig = Open();
        rig.Set("b/z", Value);
        rig.Set("a/y", Value);
        rig.Set("a/x", Value);

        var entries = rig.List();

        Assert.Equal(["a/x", "a/y", "b/z"], entries.Select(entry => entry.Name));
        Assert.All(entries, entry => Assert.DoesNotContain(Value, entry.ToString(), StringComparison.Ordinal));
    }

    [Fact]
    public void Delete_StoredAndAbsentName_ReportWhetherARowExisted()
    {
        using var rig = Open();
        rig.Set("a/b", Value);

        Assert.True(rig.Delete("A/B"));
        Assert.False(rig.Delete("a/b"));
        Assert.Null(rig.Get("a/b"));
    }

    [Fact]
    public void CreateGrant_Prefix_StoresOnlyTheSha256OfTheTokenAndRotatesOnRepeat()
    {
        using var rig = Open();

        var first = rig.CreateGrant("My-Service").Reveal();
        using var raw = RawDb.Open(rig.DbPath);
        var row = Assert.Single(RawDb.Rows(raw, "SELECT prefix, token_hash, last_used_at FROM credential_grants"));
        Assert.Equal("s:my-service", row["prefix"]);
        Assert.Equal("s:" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(first))), row["token_hash"]);
        Assert.Equal("null", row["last_used_at"]);
        Assert.True(first.Length >= 32);

        var second = rig.CreateGrant("my-service").Reveal();

        Assert.NotEqual(first, second);
        Assert.False(rig.VerifyGrant("my-service", first));
        Assert.True(rig.VerifyGrant("my-service", second));
    }

    [Fact]
    public void CreateGrant_Rotation_ClearsLastUsedAt()
    {
        using var rig = Open();
        var token = rig.CreateGrant("svc").Reveal();
        Assert.True(rig.VerifyGrant("svc", token));

        rig.CreateGrant("svc");

        Assert.Null(Assert.Single(rig.Grants()).LastUsedAt);
    }

    [Fact]
    public void VerifyGrant_Success_WritesLastUsedAtFromTheEffectTime()
    {
        using var rig = Open();
        var token = rig.CreateGrant("svc").Reveal();

        Assert.True(rig.VerifyGrant("svc", token, TestStates.Epoch.AddMinutes(3)));

        Assert.Equal("2026-03-14T09:03:00.000Z", Assert.Single(rig.Grants()).LastUsedAt);
    }

    [Fact]
    public void VerifyGrant_WithinAnHourOfTheLastUse_KeepsLastUsedAt()
    {
        using var rig = Open();
        var token = rig.CreateGrant("svc").Reveal();

        Assert.True(rig.VerifyGrant("svc", token, TestStates.Epoch));
        Assert.True(rig.VerifyGrant("svc", token, TestStates.Epoch.AddMinutes(59)));
        Assert.Equal("2026-03-14T09:00:00.000Z", Assert.Single(rig.Grants()).LastUsedAt);

        Assert.True(rig.VerifyGrant("svc", token, TestStates.Epoch.AddMinutes(61)));
        Assert.Equal("2026-03-14T10:01:00.000Z", Assert.Single(rig.Grants()).LastUsedAt);
    }

    [Theory]
    [InlineData("wrong")]
    [InlineData("")]
    public void VerifyGrant_WrongToken_IsFalseAndWritesNothing(string token)
    {
        using var rig = Open();
        rig.CreateGrant("svc");

        Assert.False(rig.VerifyGrant("svc", token));

        Assert.Null(Assert.Single(rig.Grants()).LastUsedAt);
    }

    [Theory]
    [InlineData("nobody")]
    [InlineData("A/../b")]
    [InlineData("")]
    [InlineData("-bad")]
    public void VerifyGrant_UnknownOrInvalidPrefix_IsFalseWithNoThrow(string prefix)
    {
        using var rig = Open();
        rig.CreateGrant("svc");

        Assert.False(rig.VerifyGrant(prefix, "any-token"));
        Assert.Null(Assert.Single(rig.Grants()).LastUsedAt);
    }

    [Fact]
    public void InspectGrant_ValidAndInvalidToken_NeverWritesLastUsedAt()
    {
        using var rig = Open();
        var token = rig.CreateGrant("svc").Reveal();

        var valid = rig.InspectGrant("svc", token);
        var wrong = rig.InspectGrant("svc", "wrong");
        var none = rig.InspectGrant("svc", null);
        var unknown = rig.InspectGrant("nobody", token);
        var invalid = rig.InspectGrant("A/../b", token);

        Assert.Equal((true, true), (valid.Row, valid.Valid));
        Assert.Equal((true, false), (wrong.Row, wrong.Valid));
        Assert.Equal((true, false), (none.Row, none.Valid));
        Assert.Equal((false, false), (unknown.Row, unknown.Valid));
        Assert.Equal((false, false), (invalid.Row, invalid.Valid));
        Assert.Null(Assert.Single(rig.Grants()).LastUsedAt);
    }

    [Fact]
    public void ListGrants_Entries_AreSortedAndCarryNoTokenHash()
    {
        using var rig = Open();
        rig.CreateGrant("b");
        rig.CreateGrant("a");

        var entries = rig.Grants();

        Assert.Equal(["a", "b"], entries.Select(entry => entry.Prefix));
        Assert.All(entries, entry => Assert.Equal("2026-03-14T09:00:00.000Z", entry.CreatedAt));
    }

    [Fact]
    public void DeleteGrant_StoredAndAbsentPrefix_ReportWhetherARowExisted()
    {
        using var rig = Open();
        var token = rig.CreateGrant("svc").Reveal();

        Assert.True(rig.DeleteGrant("SVC"));
        Assert.False(rig.DeleteGrant("svc"));
        Assert.False(rig.VerifyGrant("svc", token));
    }

    [Fact]
    public void CreateGrant_ScriptedRandom_MintsTheTokenInTheInterpreter()
    {
        var script = ScriptedRandom.Counting();
        using var rig = CredentialsRig.Open(_home, script);
        script.FillSizes.Clear();

        rig.CreateGrant("svc");

        Assert.NotEmpty(script.FillSizes);
    }

    [Fact]
    public void Reopen_ExistingFile_ReadsAValueWrittenBeforeTheRestart()
    {
        using (var first = Open())
            first.Set("a/b", Value);
        SqliteConnection.ClearAllPools();

        using var again = Open();

        Assert.Equal(Value, again.Get("a/b")!.Value.Reveal());
    }

    [Fact]
    public void Open_FileModeWithAKekThatDoesNotMatch_RefusesWithTheKeyResolutionText()
    {
        using (var first = Open())
            first.Set("a/b", Value);
        SqliteConnection.ClearAllPools();
        var daemon = ReadDaemonMeta();
        var unrelated = RandomNumberGenerator.GetBytes(32);
        File.Delete(_home.Paths.KeyPath);
        KeyFile.Mint(_home.Paths.KeyPath, unrelated, KeyFingerprint.Of(unrelated));

        var thrown = Assert.Throws<KeyResolutionRefusedException>(() => CredentialsRig.OpenAgainst(_home, daemon));

        Assert.Equal(
            $"key resolution refused: no resolvable candidate matches recorded key_id {daemon.KeyId} (recorded source: file)",
            thrown.Message
        );
    }

    [Fact]
    public void Open_KeychainMode_WrapsTheDataKeyWithTheKekTheDaemonRecorded()
    {
        var keychain = new FakeKeychain(null);
        using var rig = CredentialsRig.Open(
            _home,
            tweak: seams => new StoreSeams(new Dictionary<string, string?>(seams.Env) { ["DG_KEY_SOURCE"] = "keychain" }) { Keychain = keychain, Random = seams.Random, Time = seams.Time }
        );
        rig.Set("a/b", Value);

        Assert.Equal("keychain", rig.Daemon!.Opened.Meta.KeySource);
        Assert.Equal(Value, rig.Get("a/b")!.Value.Reveal());
        Assert.DoesNotContain("remove", keychain.Calls);
    }

    private CryptoMeta ReadDaemonMeta()
    {
        using var raw = RawDb.Open(_home.DbPath);
        var row = Assert.Single(RawDb.Rows(raw, "SELECT format_version, key_id, key_source, wrapped_data_key FROM crypto_meta"));
        return new CryptoMeta(int.Parse(row["format_version"][2..], System.Globalization.CultureInfo.InvariantCulture), row["key_id"][2..], row["key_source"][2..], Convert.FromBase64String(row["wrapped_data_key"]["blob:".Length..]));
    }

    private static byte[] Blob(Dictionary<string, string> row, string column) => Convert.FromBase64String(row[column]["blob:".Length..]);

    private static void AssertCheckRefuses(SqliteConnection raw, string sql) =>
        Assert.Contains("CHECK constraint failed", Assert.Throws<SqliteException>(() => RawDb.Run(raw, sql)).Message, StringComparison.Ordinal);
}

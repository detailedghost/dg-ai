using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Crypto;
using Dg.Daemon.DgDb;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.DgDb;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Credentials;

public sealed class CredentialsDgDbTests : IDisposable
{
    private static readonly JsValue Golden = AgeTestKit.Cred;

    private static readonly JsValue IdentityTexts = AgeTestKit.Identity.At("identity");

    private static readonly JsValue AgeTexts = AgeTestKit.Identity.At("age");

    private readonly StoreHome _home = new();

    public void Dispose()
    {
        SqliteConnection.ClearAllPools();
        _home.Dispose();
    }

    private static DateTimeOffset GoldenNow => DateTimeOffset.Parse(Golden.Text("now"), System.Globalization.CultureInfo.InvariantCulture);

    private static ScriptedRandom GoldenRandom() =>
        ScriptedRandom.Replay(Golden.List("sets").Select(set => Convert.FromHexString(set.Text("ivHex"))), []);

    private static string Hex(Dictionary<string, string> row, string column) => Convert.ToHexStringLower(Convert.FromBase64String(row[column]["blob:".Length..]));

    private static Dictionary<string, string> RowOf(string dbPath, string table, string name)
    {
        using var raw = RawDb.Open(dbPath);
        var key = table.EndsWith("grants", StringComparison.Ordinal) ? "prefix" : "name";
        return Assert.Single(RawDb.Rows(raw, $"SELECT * FROM {table} WHERE {key} = '{name}'"));
    }

    private CredentialsRig Live(ScriptedRandom? random = null, ManualTimeProvider? time = null, Func<StoreSeams, StoreSeams>? tweak = null) =>
        CredentialsRig.OpenLive(_home, random, time, tweak);

    private void MakeLiveFile() => DgDbFile.MakeLive(_home.Paths.DgDbPath);

    private Action OpenLiveWith(IAgeUnwrapper age, Func<StoreSeams, StoreSeams>? tweak = null) =>
        () => CredentialsRig.OpenLive(_home, tweak: seams => tweak is null ? seams with { Age = age } : tweak(seams with { Age = age })).Dispose();

    [Fact]
    public void Set_EachFixtureRow_WritesTheBytesOfTheFixtureForTheFixedKeyAndNonce()
    {
        using var rig = Live(GoldenRandom(), new ManualTimeProvider(GoldenNow));

        foreach (var set in Golden.List("sets"))
        {
            rig.Set(set.Text("name"), set.Text("value"), set.At("meta"), GoldenNow);

            var expected = set.At("row");
            var row = RowOf(rig.DbPath, "cred_credentials", expected.Text("name"));
            Assert.Equal(expected.Text("value_ciphertext"), Hex(row, "value_ciphertext"));
            Assert.Equal(expected.Text("value_iv"), Hex(row, "value_iv"));
            Assert.Equal(expected.Text("value_tag"), Hex(row, "value_tag"));
            Assert.Equal("s:" + expected.Text("meta_json"), row["meta_json"]);
            Assert.Equal("s:" + expected.Text("created_at"), row["created_at"]);
            Assert.Equal("s:" + expected.Text("updated_at"), row["updated_at"]);
        }
    }

    [Fact]
    public void Aad_EachFixtureRow_IsTheScopeAndVersionOfTheFixture()
    {
        foreach (var set in Golden.List("sets"))
        {
            var name = set.At("row").Text("name");

            var aad = Aad.Build("credentials.value", CredentialsDgDb.AadScope, name, CredentialsDgDb.FormatVersion);

            Assert.Equal(set.Text("aad"), Encoding.UTF8.GetString(aad));
        }
    }

    [Fact]
    public void Get_EachFixtureRow_ReadsTheValueAndMetaBack()
    {
        using var rig = Live(GoldenRandom(), new ManualTimeProvider(GoldenNow));
        foreach (var set in Golden.List("sets"))
            rig.Set(set.Text("name"), set.Text("value"), set.At("meta"), GoldenNow);

        foreach (var set in Golden.List("sets"))
        {
            var record = rig.Get(set.Text("name"))!;

            Assert.Equal(set.Text("value"), record.Value.Reveal());
            Assert.Equal(Encoding.UTF8.GetString(JsJson.Stringify(set.At("meta"))), Encoding.UTF8.GetString(JsJson.Stringify(record.Meta)));
            Assert.Equal(Golden.Text("now"), record.UpdatedAt);
        }
    }

    [Fact]
    public void Get_RowWrittenByTypeScriptWithTheFixtureKey_Decrypts()
    {
        using var rig = Live();
        foreach (var set in Golden.List("sets"))
        {
            var row = set.At("row");
            DgDbFile.Sql(
                rig.DbPath,
                $"INSERT INTO cred_credentials (name, value_ciphertext, value_iv, value_tag, meta_json, created_at, updated_at) VALUES ('{row.Text("name")}', x'{row.Text("value_ciphertext")}', x'{row.Text("value_iv")}', x'{row.Text("value_tag")}', '{row.Text("meta_json")}', '{row.Text("created_at")}', '{row.Text("updated_at")}')"
            );
        }

        foreach (var set in Golden.List("sets"))
            Assert.Equal(set.Text("value"), rig.Get(set.Text("name"))!.Value.Reveal());
    }

    [Fact]
    public void VerifyGrant_FixtureRow_AcceptsTheFixtureTokenAndItsHashIsTheSha256()
    {
        var grant = Golden.At("grant");
        using var rig = Live();
        var row = grant.At("row");
        DgDbFile.Sql(rig.DbPath, $"INSERT INTO cred_grants (prefix, token_hash, created_at, last_used_at) VALUES ('{row.Text("prefix")}', '{row.Text("token_hash")}', '{row.Text("created_at")}', NULL)");

        Assert.Equal(row.Text("token_hash"), Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(grant.Text("token")))));
        Assert.True(rig.VerifyGrant(grant.Text("prefix"), grant.Text("token"), GoldenNow));
        Assert.False(rig.VerifyGrant(grant.Text("prefix"), grant.Text("token") + "x", GoldenNow));
        Assert.Equal(Golden.Text("now"), Assert.Single(rig.Grants()).CreatedAt);
    }

    [Fact]
    public void CreateGrant_Prefix_WritesARowOfTheFixtureShape()
    {
        var grant = Golden.At("grant");
        using var rig = Live(time: new ManualTimeProvider(GoldenNow));

        var token = rig.CreateGrant(grant.Text("prefix"), GoldenNow).Reveal();

        var row = RowOf(rig.DbPath, "cred_grants", grant.Text("prefix"));
        Assert.Equal(["created_at", "last_used_at", "prefix", "token_hash"], row.Keys.Order(StringComparer.Ordinal));
        Assert.Equal("s:" + grant.At("row").Text("created_at"), row["created_at"]);
        Assert.Equal("null", row["last_used_at"]);
        Assert.Equal("s:" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(token))), row["token_hash"]);
    }

    [Fact]
    public void Delete_FixtureName_LeavesTheNamesOfTheFixture()
    {
        using var rig = Live(GoldenRandom(), new ManualTimeProvider(GoldenNow));
        foreach (var set in Golden.List("sets"))
            rig.Set(set.Text("name"), set.Text("value"), set.At("meta"), GoldenNow);
        var after = Golden.At("afterDelete");

        Assert.True(rig.Delete(after.Text("deleted")));

        Assert.Equal(after.List("remaining").Select(name => name.AsString()), rig.List().Select(entry => entry.Name));
    }

    [Fact]
    public void Get_CiphertextMovedToAnotherRow_FailsToAuthenticate()
    {
        using var rig = Live();
        rig.Set("a/b", "fixture-value-1");
        rig.Set("a/c", "fixture-value-2");
        DgDbFile.Sql(rig.DbPath, "DELETE FROM cred_credentials WHERE name = 'a/c'; UPDATE cred_credentials SET name = 'a/c' WHERE name = 'a/b'");

        Assert.Equal(CipherBox.AuthenticationFailed, Assert.Throws<EnvelopeException>(() => rig.Get("a/c")).Message);
    }

    [Fact]
    public void Get_RowSealedForTheLegacyScope_FailsToAuthenticate()
    {
        using var rig = Live();
        rig.Set("a/b", "fixture-value-1");
        using var box = new CipherBox(CredentialsRig.TestDek, SystemRandomSource.Instance);
        var sealedForLegacy = box.EncryptRecord("fixture-value-1", Aad.Build("credentials.value", "credentials", "a/b", 1));
        DgDbFile.Sql(
            rig.DbPath,
            $"UPDATE cred_credentials SET value_ciphertext = x'{Convert.ToHexString(sealedForLegacy.Ciphertext)}', value_iv = x'{Convert.ToHexString(sealedForLegacy.Nonce)}', value_tag = x'{Convert.ToHexString(sealedForLegacy.Tag)}'"
        );

        Assert.Equal(CipherBox.AuthenticationFailed, Assert.Throws<EnvelopeException>(() => rig.Get("a/b")).Message);
    }

    [Fact]
    public void Set_Value_LeavesNoPlaintextInTheDatabaseFiles()
    {
        const string value = "fixture-plaintext-marker-77aa";
        using var rig = Live();
        rig.Set("a/b", value);
        SqliteConnection.ClearAllPools();

        foreach (var file in new[] { rig.DbPath, rig.DbPath + "-wal", rig.DbPath + "-shm" }.Where(File.Exists))
            Assert.False(SharedFile.ReadAllBytes(file).AsSpan().IndexOf(Encoding.UTF8.GetBytes(value)) >= 0, file);
    }

    [Fact]
    public void Open_LiveHome_NeverCreatesCredentialsDbAndRunsAgeOnceBeforeAnyRequest()
    {
        using var rig = Live();

        Assert.False(File.Exists(_home.Paths.CredentialsDbPath));
        Assert.Equal(AgeTestKit.IdentityLine(), Assert.Single(rig.Age!.Identities));
        rig.Set("a/b", "fixture-value-1");
        rig.Get("a/b");
        Assert.Single(rig.Age.Identities);
        Assert.False(File.Exists(_home.Paths.CredentialsDbPath));
    }

    [Fact]
    public void Open_LiveHome_ClearsTheDataKeyBytesOnceTheCipherHoldsThem()
    {
        using var rig = Live();

        Assert.NotNull(rig.Age!.LastOutput);
        Assert.All(rig.Age.LastOutput!, value => Assert.Equal(0, value));
    }

    [Fact]
    public void Open_NoCredLive_UsesCredentialsDbAndLeavesDgDbUntouched()
    {
        DgDbFile.Create(_home.Paths.DgDbPath);
        SqliteConnection.ClearAllPools();
        var before = Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(_home.Paths.DgDbPath)));
        var entries = Directory.GetFiles(_home.Paths.StateDir, "dg.db*").Order().ToArray();

        using (var rig = CredentialsRig.Open(_home))
        {
            rig.Set("a/b", "fixture-value-1");
            Assert.True(File.Exists(_home.Paths.CredentialsDbPath));
        }

        SqliteConnection.ClearAllPools();
        Assert.Equal(before, Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(_home.Paths.DgDbPath))));
        Assert.Equal(entries, Directory.GetFiles(_home.Paths.StateDir, "dg.db*").Order().ToArray());
    }

    [Fact]
    public void Open_NoDgDb_CreatesNoDgDb()
    {
        using (var rig = CredentialsRig.Open(_home))
            rig.Set("a/b", "fixture-value-1");

        Assert.False(File.Exists(_home.Paths.DgDbPath));
    }

    [Theory]
    [InlineData("'1'")]
    [InlineData("0")]
    [InlineData("2")]
    [InlineData("1.0")]
    public void Open_CredLiveThatIsNotTheInteger1_UsesCredentialsDb(string literal)
    {
        DgDbFile.Create(_home.Paths.DgDbPath);
        DgDbFile.SetMeta(_home.Paths.DgDbPath, "cred_live", literal);

        using var rig = CredentialsRig.Open(_home);

        rig.Set("a/b", "fixture-value-1");
        Assert.True(File.Exists(_home.Paths.CredentialsDbPath));
    }

    [Fact]
    public void Open_CredDomainAboveTheSupportedVersion_ThrowsTheForwardOnlyTextBeforeAnyAgeCall()
    {
        DgDbFile.Create(_home.Paths.DgDbPath, credVersion: 2);
        DgDbFile.SetMeta(_home.Paths.DgDbPath, "dek_wrapped", "x'01'");
        DgDbFile.SetMeta(_home.Paths.DgDbPath, "cred_live", "1");
        var age = new FakeAgeUnwrapper(CredentialsRig.TestDek);

        var thrown = Assert.Throws<DgDbForwardOnlyException>(OpenLiveWith(age));

        Assert.Equal("dg.db domain \"cred\" is at version 2, newer than this build supports (1); upgrade dg", thrown.Message);
        Assert.Empty(age.Identities);
    }

    [Fact]
    public void Open_CoreDomainAboveTheBuildVersion_ThrowsTheForwardOnlyText()
    {
        MakeLiveFile();
        DgDbFile.Sql(_home.Paths.DgDbPath, "UPDATE schema_migrations SET version = 2 WHERE domain = 'core'");

        var thrown = Assert.Throws<DgDbForwardOnlyException>(OpenLiveWith(new FakeAgeUnwrapper(CredentialsRig.TestDek)));

        Assert.Equal("dg.db domain \"core\" is at version 2, newer than this build supports (1); upgrade dg", thrown.Message);
    }

    [Fact]
    public void Open_LiveHomeWhoseCredDomainIsNotSetUp_RefusesAndChangesNothing()
    {
        DgDbFile.Create(_home.Paths.DgDbPath, cred: false);
        DgDbFile.SetMeta(_home.Paths.DgDbPath, "dek_wrapped", "x'01'");
        DgDbFile.SetMeta(_home.Paths.DgDbPath, "cred_live", "1");
        SqliteConnection.ClearAllPools();
        var tables = DgDbFile.TableNames(_home.Paths.DgDbPath);

        var thrown = Assert.Throws<InvalidOperationException>(OpenLiveWith(new FakeAgeUnwrapper(CredentialsRig.TestDek)));

        Assert.Equal("dg.db is marked live but its \"cred\" domain is not set up", thrown.Message);
        Assert.Equal(tables, DgDbFile.TableNames(_home.Paths.DgDbPath));
    }

    [Fact]
    public void Open_UnwrapperRefusesTheKey_ThrowsTheDataKeyTextWithTheUnwrapperText()
    {
        var age = new FakeAgeUnwrapper(failure: Dg.Daemon.DgDb.AgeTexts.NoMatch);

        var thrown = Assert.Throws<DekUnavailableException>(OpenLiveWith(age));

        Assert.Equal("cannot open the dg.db data key: age decrypt failed: the age identity does not match any recipient", thrown.Message);
    }

    [Theory]
    [InlineData(31)]
    [InlineData(33)]
    public void Open_AgeAnswersTheWrongNumberOfBytes_ThrowsTheWrongLengthText(int length)
    {
        var thrown = Assert.Throws<DekUnavailableException>(OpenLiveWith(new FakeAgeUnwrapper(new byte[length])));

        Assert.Equal("cannot open the dg.db data key: " + AgeTexts.Text("wrongLength"), thrown.Message);
    }

    [Fact]
    public void Open_NoWrappedKeyInDgDb_ThrowsTheNoWrappedKeyTextAndAgeDoesNotRun()
    {
        MakeLiveFile();
        DgDbFile.Sql(_home.Paths.DgDbPath, "DELETE FROM core_meta WHERE key = 'dek_wrapped'");
        var age = new FakeAgeUnwrapper(CredentialsRig.TestDek);

        var thrown = Assert.Throws<DekUnavailableException>(OpenLiveWith(age));

        Assert.Equal("cannot open the dg.db data key: " + AgeTexts.Text("noWrappedKey"), thrown.Message);
        Assert.Empty(age.Identities);
    }

    [Fact]
    public void Open_WrappedKeyStoredAsText_ThrowsTheNoWrappedKeyText()
    {
        MakeLiveFile();
        DgDbFile.SetMeta(_home.Paths.DgDbPath, "dek_wrapped", "'not a blob'");

        var thrown = Assert.Throws<DekUnavailableException>(OpenLiveWith(new FakeAgeUnwrapper(CredentialsRig.TestDek)));

        Assert.Equal("cannot open the dg.db data key: " + AgeTexts.Text("noWrappedKey"), thrown.Message);
    }

    [Fact]
    public void Open_IdentityFileFromTheEnvironmentIsMissing_ThrowsTheNotFoundText()
    {
        var missing = Path.Combine(_home.Root, "missing.key");
        MakeLiveFile();

        var thrown = Assert.Throws<DekUnavailableException>(
            OpenLiveWith(
                new FakeAgeUnwrapper(CredentialsRig.TestDek),
                seams => seams with { Env = new Dictionary<string, string?>(seams.Env) { [AgeIdentityReader.EnvVariable] = missing } }
            )
        );

        Assert.Equal("cannot open the dg.db data key: " + AgeTestKit.Expand(IdentityTexts.Text("envMissing"), missing), thrown.Message);
    }

    [Fact]
    public void Open_IdentityFileIsADirectory_ThrowsTheNotRegularText()
    {
        var folder = Path.Combine(_home.Root, "identity-folder");
        Directory.CreateDirectory(folder);
        MakeLiveFile();

        var thrown = Assert.Throws<DekUnavailableException>(
            OpenLiveWith(
                new FakeAgeUnwrapper(CredentialsRig.TestDek),
                seams => seams with { Env = new Dictionary<string, string?>(seams.Env) { [AgeIdentityReader.EnvVariable] = folder } }
            )
        );

        Assert.Equal("cannot open the dg.db data key: " + AgeTestKit.Expand(IdentityTexts.Text("notRegular"), folder), thrown.Message);
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void Open_IdentityFileHasMode644_ThrowsTheModeText()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "file modes do not apply on Windows");
        var file = Path.Combine(_home.Root, "loose.key");
        File.WriteAllText(file, AgeTestKit.IdentityLine() + "\n");
        File.SetUnixFileMode(file, (UnixFileMode)0b110_100_100);
        MakeLiveFile();

        var thrown = Assert.Throws<DekUnavailableException>(
            OpenLiveWith(
                new FakeAgeUnwrapper(CredentialsRig.TestDek),
                seams => seams with { Env = new Dictionary<string, string?>(seams.Env) { [AgeIdentityReader.EnvVariable] = file } }
            )
        );

        Assert.Equal("cannot open the dg.db data key: " + AgeTestKit.Expand(IdentityTexts.At("mode").Text("text"), file), thrown.Message);
    }

    [Fact]
    public void Open_NoIdentityAnywhere_ThrowsTheNoIdentityText()
    {
        MakeLiveFile();

        var thrown = Assert.Throws<DekUnavailableException>(
            OpenLiveWith(
                new FakeAgeUnwrapper(CredentialsRig.TestDek),
                seams => seams with { Env = Without(seams.Env, AgeIdentityReader.EnvVariable), IdentityBackendFor = _ => new FakeKeychain(null) }
            )
        );

        Assert.Equal("cannot open the dg.db data key: " + AgeTexts.Text("noIdentity"), thrown.Message);
    }

    [Fact]
    public void Open_IdentityInTheKeychain_UnwrapsTheKey()
    {
        MakeLiveFile();
        Directory.CreateDirectory(_home.Paths.StateDir);
        File.WriteAllText(Path.Combine(_home.Paths.StateDir, AgeIdentityReader.KeychainMarkName), "in keychain\n");
        var keychain = new FakeKeychain(Convert.ToBase64String(Encoding.UTF8.GetBytes(AgeTestKit.IdentityLine())));
        var age = new FakeAgeUnwrapper(CredentialsRig.TestDek);

        OpenLiveWith(age, seams => seams with { Env = Without(seams.Env, AgeIdentityReader.EnvVariable), IdentityBackendFor = _ => keychain })();

        Assert.Equal(AgeTestKit.IdentityLine(), Assert.Single(age.Identities));
    }

    [Fact]
    public void Open_KeychainHoldsTheIdentityButIsUnreachable_FailsAndDoesNotReadTheFile()
    {
        MakeLiveFile();
        Directory.CreateDirectory(_home.Paths.StateDir);
        File.WriteAllText(Path.Combine(_home.Paths.StateDir, AgeIdentityReader.KeychainMarkName), "in keychain\n");
        var fileIdentity = Path.Combine(_home.Paths.StateDir, AgeIdentityReader.FileName);
        File.WriteAllText(fileIdentity, AgeTestKit.IdentityLine() + "\n");
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(fileIdentity, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        var age = new FakeAgeUnwrapper(CredentialsRig.TestDek);

        var thrown = Assert.Throws<DekUnavailableException>(
            OpenLiveWith(age, seams => seams with { Env = Without(seams.Env, AgeIdentityReader.EnvVariable), IdentityBackendFor = _ => new FakeKeychain(null, new FakeKeychainOptions { LookupUnreachable = true }) })
        );

        Assert.Equal("cannot open the dg.db data key: " + IdentityTexts.Text("keychainUnreachable"), thrown.Message);
        Assert.True(thrown.KeychainUnreachable);
        Assert.Empty(age.Identities);
    }

    [Fact]
    public void Open_DataKeyFailure_MessageHoldsNeitherTheIdentityNorKeyBytes()
    {
        var thrown = Assert.Throws<DekUnavailableException>(OpenLiveWith(new AgeUnwrapper()));

        Assert.Equal("cannot open the dg.db data key: " + Dg.Daemon.DgDb.AgeTexts.BadIdentity, thrown.Message);
        Assert.DoesNotContain(AgeTestKit.IdentityLine(), thrown.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void ToString_OfTheOpenedRecordAndTheException_ShowsNoKeyAndNoCredentialValue()
    {
        const string value = "fixture-record-value-5c1d";
        using var rig = Live();
        rig.Set("a/b", value);

        var opened = rig.Opened.ToString();
        var exception = new DekUnavailableException("age decrypt failed: first line").ToString();

        foreach (var text in new[] { opened, exception })
        {
            Assert.DoesNotContain(value, text, StringComparison.Ordinal);
            Assert.DoesNotContain(Convert.ToHexStringLower(CredentialsRig.TestDek), text, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain(Convert.ToBase64String(CredentialsRig.TestDek), text, StringComparison.Ordinal);
            Assert.DoesNotContain(AgeTestKit.IdentityLine(), text, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void Dispose_Interpreter_ClosesTheDgDbConnection()
    {
        var rig = Live();
        rig.Set("a/b", "fixture-value-1");
        Assert.True(File.Exists(rig.DbPath + "-wal"));

        rig.Interpreter.Dispose();

        Assert.False(File.Exists(rig.DbPath + "-wal"));
        rig.Daemon!.Dispose();
    }

    [Fact]
    public void Operations_TheSameScenarioOnBothBackends_GiveTheSameTranscript()
    {
        string legacy;
        using (var rig = CredentialsRig.Open(_home))
            legacy = Transcript(rig);
        using var other = new StoreHome();
        string live;
        using (var rig = CredentialsRig.OpenLive(other))
            live = Transcript(rig);

        Assert.Equal(legacy, live);
        Assert.Contains("grants:svc|2026-03-14T09:00:00.000Z|2026-03-14T10:01:00.000Z", live, StringComparison.Ordinal);
    }

    [Fact]
    public void Operations_BothBackendsSeeTheSameSqlShapeForTheirTables()
    {
        using var legacy = CredentialsRig.Open(_home);
        using var other = new StoreHome();
        using var live = CredentialsRig.OpenLive(other);

        Assert.Equal(Shape(legacy.DbPath, "credentials"), Shape(live.DbPath, "cred_credentials").Replace("cred_credentials", "credentials", StringComparison.Ordinal));
        Assert.Equal(Shape(legacy.DbPath, "credential_grants"), Shape(live.DbPath, "cred_grants").Replace("cred_grants", "credential_grants", StringComparison.Ordinal));
    }

    private static string Shape(string dbPath, string table)
    {
        using var raw = RawDb.Open(dbPath);
        return string.Concat(Assert.Single(RawDb.Rows(raw, $"SELECT sql FROM sqlite_master WHERE name = '{table}'"))["sql"].Where(c => !char.IsWhiteSpace(c)));
    }

    private static Dictionary<string, string?> Without(IReadOnlyDictionary<string, string?> env, string name)
    {
        var copy = new Dictionary<string, string?>(env);
        copy.Remove(name);
        return copy;
    }

    private static string Transcript(CredentialsRig rig)
    {
        var lines = new List<string>();
        var at = TestStates.Epoch;
        rig.Set("a/x", "value-one", CredentialsRig.MetaOf("""{"k":1}"""), at);
        rig.Set("B/Y", "value-two", at: at.AddMinutes(1));
        rig.Set("a/x", "value-one-again", CredentialsRig.MetaOf("""{"k":2}"""), at.AddMinutes(2));
        foreach (var name in new[] { "A/X", "b/y", "a/missing" })
        {
            var record = rig.Get(name);
            lines.Add($"get:{name}|{record?.Value.Reveal()}|{(record is null ? "" : Encoding.UTF8.GetString(JsJson.Stringify(record.Meta)))}|{record?.UpdatedAt}");
        }
        lines.Add("list:" + string.Join(",", rig.List().Select(entry => $"{entry.Name}={entry.UpdatedAt}")));
        var token = rig.CreateGrant("Svc", at).Reveal();
        lines.Add($"verify:{rig.VerifyGrant("svc", token, at)}|{rig.VerifyGrant("svc", "wrong", at)}|{rig.VerifyGrant("nobody", token, at)}|{rig.VerifyGrant("A/../b", token, at)}");
        lines.Add($"verify-soon:{rig.VerifyGrant("svc", token, at.AddMinutes(59))}");
        lines.Add($"verify-later:{rig.VerifyGrant("svc", token, at.AddMinutes(61))}");
        foreach (var probe in new (string Prefix, string? Token)[] { ("svc", token), ("svc", "wrong"), ("svc", null), ("nobody", token) })
        {
            var inspected = rig.InspectGrant(probe.Prefix, probe.Token);
            lines.Add($"inspect:{probe.Prefix}|{probe.Token is null}|{inspected.Row}|{inspected.Valid}");
        }
        lines.Add("grants:" + string.Join(",", rig.Grants().Select(grant => $"{grant.Prefix}|{grant.CreatedAt}|{grant.LastUsedAt}")));
        lines.Add($"delete:{rig.Delete("a/x")}|{rig.Delete("a/x")}|{rig.Get("a/x") is null}");
        lines.Add($"delete-grant:{rig.DeleteGrant("svc")}|{rig.DeleteGrant("svc")}|{rig.VerifyGrant("svc", token, at)}");
        return string.Join("\n", lines);
    }
}

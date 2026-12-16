using System.Security.Cryptography;
using Dg.Daemon.Crypto;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Store;

public sealed class StoreBootstrapTests : IDisposable
{
    private const string Session = "session-restart-1";

    private readonly StoreHome _home = new();

    public void Dispose() => _home.Dispose();

    private Dictionary<string, string?> EnvWith(params (string Key, string? Value)[] changes)
    {
        var env = new Dictionary<string, string?>(_home.Env, StringComparer.Ordinal);
        foreach (var (key, value) in changes)
            env[key] = value;
        return env;
    }

    [Fact]
    public void Open_FreshHome_RecordsTheCryptoMetaRowAndMintsTheKeyFile()
    {
        using var rig = StoreRig.Open(_home);

        var meta = rig.Opened.Meta;

        Assert.Equal(16, rig.Opened.UserVersion);
        Assert.Equal("file", meta.KeySource);
        Assert.False(string.IsNullOrEmpty(meta.KeyId));
        Assert.NotEmpty(meta.WrappedDataKey);
        Assert.True(File.Exists(_home.Paths.KeyPath));
        using var raw = RawDb.Open(_home.DbPath);
        var row = Assert.Single(RawDb.Rows(raw, "SELECT id, format_version, key_id, key_source, wrapped_data_key FROM crypto_meta"));
        Assert.Equal("n:1", row["id"]);
        Assert.Equal("n:" + meta.FormatVersion, row["format_version"]);
        Assert.Equal("s:" + meta.KeyId, row["key_id"]);
        Assert.Equal("s:file", row["key_source"]);
        Assert.Equal("blob:" + Convert.ToBase64String(meta.WrappedDataKey), row["wrapped_data_key"]);
    }

    [Fact]
    public void Open_ReopenWithTheSameKeyFile_ReadsAMessageWrittenBeforeTheRestart()
    {
        using (var first = StoreRig.Open(_home))
            first.InsertMessage(Session, "m1", "user", "still readable after restart");

        using var reopened = StoreRig.Open(_home);

        Assert.Equal(new[] { "still readable after restart" }, reopened.PeekAll(Session).Select(message => message.Body));
    }

    [Fact]
    public void Open_KeyFileReplacedWithAnUnrelatedKey_RefusesAndKeepsTheRecordedKeyId()
    {
        string recordedKeyId;
        using (var first = StoreRig.Open(_home))
            recordedKeyId = first.Opened.Meta.KeyId;
        File.Delete(_home.Paths.KeyPath);
        var unrelated = RandomNumberGenerator.GetBytes(32);
        KeyFile.Mint(_home.Paths.KeyPath, unrelated, KeyFingerprint.Of(unrelated));

        Assert.Throws<KeyResolutionRefusedException>(() => StoreRig.TryOpen(_home));

        using var raw = RawDb.Open(_home.DbPath);
        Assert.Equal("s:" + recordedKeyId, RawDb.Rows(raw, "SELECT key_id FROM crypto_meta")[0]["key_id"]);
    }

    [Fact]
    public void Open_FileKeySource_NeverTouchesAnInjectedKeychain()
    {
        var keychain = new FakeKeychain(null, new FakeKeychainOptions { RejectWith = "the suite must never touch a keychain in file mode" });
        var seams = new StoreSeams(EnvWith(("DG_KEY_SOURCE", "file"))) { Keychain = keychain };

        using var opened = Assert.IsType<StoreOpened>(StoreRig.TryOpen(_home, seams)).Interpreter;

        Assert.Empty(keychain.Calls);
    }

    [Fact]
    public void Open_KeychainKeySourceReopened_NeverStoresOrRemoves()
    {
        var keychain = new FakeKeychain(null);
        var seams = new StoreSeams(EnvWith(("DG_KEY_SOURCE", "keychain"))) { Keychain = keychain };
        Assert.IsType<StoreOpened>(StoreRig.TryOpen(_home, seams)).Interpreter.Dispose();
        keychain.Calls.Clear();

        Assert.IsType<StoreOpened>(StoreRig.TryOpen(_home, seams)).Interpreter.Dispose();

        Assert.DoesNotContain("store", keychain.Calls);
        Assert.DoesNotContain("remove", keychain.Calls);
        Assert.Contains("lookup", keychain.Calls);
    }

    [Fact]
    public void Open_TestEnvironmentWithNoFakeBackendAndNoFileKeySource_RefusesTheRealKeychain()
    {
        var seams = new StoreSeams(EnvWith(("DG_KEY_SOURCE", null), ("NODE_ENV", "test")));

        Assert.Throws<RealKeychainInTestException>(() => StoreRig.TryOpen(_home, seams));
    }

    [Fact]
    public void Open_LegacyDaemonFolderThatHasNotMoved_ReturnsTheKeptTextAndCreatesNoFile()
    {
        var legacy = Path.Combine(_home.Paths.LegacyHome, "daemon");
        Directory.CreateDirectory(legacy);
        File.WriteAllText(Path.Combine(legacy, "daemon.db"), "legacy bytes");

        var outcome = StoreRig.TryOpen(_home);

        Assert.Equal($"dg: {legacy} has not moved to {_home.Paths.DaemonDir}; run dg install", Assert.IsType<StoreBlocked>(outcome).Text);
        Assert.False(File.Exists(_home.DbPath));
        Assert.False(Directory.Exists(_home.Paths.DaemonDir));
    }

    [Fact]
    public void Open_NothingLeftToMove_Opens()
    {
        using var opened = Assert.IsType<StoreOpened>(StoreRig.TryOpen(_home)).Interpreter;

        Assert.True(File.Exists(_home.DbPath));
    }

    [Fact]
    public void Open_DatabaseBelowSixteen_ReturnsNeedsBunMigrationAndDoesNoKeyWork()
    {
        Directory.CreateDirectory(_home.Paths.DaemonDir);
        using (var raw = RawDb.Create(_home.DbPath))
        {
            RawDb.Run(raw, "CREATE TABLE placeholder (id INTEGER PRIMARY KEY) STRICT");
            RawDb.Run(raw, "PRAGMA user_version = 15");
        }

        var outcome = StoreRig.TryOpen(_home);

        Assert.Equal(15, Assert.IsType<StoreNeedsBunMigration>(outcome).UserVersion);
        Assert.False(File.Exists(_home.Paths.KeyPath));
        Assert.False(File.Exists(_home.WalPath));
    }

    [Fact]
    public void Open_DatabaseAboveSixteen_ThrowsTheForwardOnlyText()
    {
        Directory.CreateDirectory(_home.Paths.DaemonDir);
        using (var raw = RawDb.Create(_home.DbPath))
        {
            RawDb.Run(raw, "CREATE TABLE placeholder (id INTEGER PRIMARY KEY) STRICT");
            RawDb.Run(raw, "PRAGMA user_version = 17");
        }

        var thrown = Assert.Throws<ForwardOnlyVersionException>(() => StoreRig.TryOpen(_home));

        Assert.Equal(ForwardOnlyVersionException.Format(17, 16), thrown.Message);
    }

    private const string FakeSharedSecretTool = """
        #!/bin/sh
        if [ "$1" = "lookup" ]; then
            [ -f "$DIR/key.txt" ] || exit 1
            IFS= read -r line < "$DIR/key.txt"
            printf '%s\n' "$line"
            exit 0
        fi
        if [ "$1" = "store" ]; then
            IFS= read -r line
            printf 'store\n' >> "$DIR/stores.txt"
            printf '%s' "$line" > "$DIR/key.txt"
            exit 0
        fi
        exit 2
        """;

    [Theory]
    [InlineData("file")]
    [InlineData("keychain")]
    [InlineData("auto")]
    public async Task Open_TwoProcessesMakingTheFirstCryptoMetaWriteAtOnce_EndWithOneWrappedKeyAndReadEachOthersRows(string keySource)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the child launcher uses the setsid word");
        Assert.SkipWhen(keySource != "file" && !OperatingSystem.IsLinux(), "the shared fake keychain is a secret-tool script; macOS uses security");
        using var tool = new FakeTool("secret-tool", FakeSharedSecretTool);
        var extra = new Dictionary<string, string?>(tool.Env(), StringComparer.Ordinal) { ["DG_KEY_SOURCE"] = keySource, ["NODE_ENV"] = null };
        if (keySource == "file")
            extra = new Dictionary<string, string?>(StringComparer.Ordinal) { ["DG_KEY_SOURCE"] = "file" };
        var gate = Directory.CreateTempSubdirectory("dg-store-gate-").FullName;
        try
        {
            var left = Task.Run(() => StoreChildMode.Spawn(_home, "open-write", "left", "right", gate, extra), TestContext.Current.CancellationToken);
            var right = Task.Run(() => StoreChildMode.Spawn(_home, "open-write", "right", "left", gate, extra), TestContext.Current.CancellationToken);
            SpinWait.SpinUntil(() => File.Exists(Path.Combine(gate, "ready-left")) && File.Exists(Path.Combine(gate, "ready-right")), TimeSpan.FromSeconds(60));
            File.WriteAllText(Path.Combine(gate, "go"), "go");
            var results = await Task.WhenAll(left, right);

            Assert.All(results, result => Assert.Equal(0, result.Status));
            var lines = results.Select(result => System.Text.Encoding.UTF8.GetString(result.Stdout.Span).Split('\n')).ToList();
            Assert.Equal(lines[0][0], lines[1][0]);
            Assert.Equal(lines[0][1], lines[1][1]);
            Assert.All(lines, parts => Assert.Equal(new[] { "body-left", "body-right" }, parts[2].Split(',').Order(StringComparer.Ordinal)));
            using var raw = RawDb.Open(_home.DbPath);
            var meta = Assert.Single(RawDb.Rows(raw, "SELECT key_id, key_source, wrapped_data_key FROM crypto_meta"));
            Assert.Equal("s:" + lines[0][0], meta["key_id"]);
            Assert.Equal("blob:" + lines[0][1], meta["wrapped_data_key"]);
            if (keySource != "file")
            {
                Assert.Equal("s:keychain", meta["key_source"]);
                Assert.Single(File.ReadAllLines(Path.Combine(tool.Directory, "stores.txt")));
                var stored = Convert.FromBase64String(File.ReadAllText(Path.Combine(tool.Directory, "key.txt")).Trim());
                Assert.Equal("s:" + KeyFingerprint.Of(stored), meta["key_id"]);
            }
        }
        finally
        {
            Directory.Delete(gate, recursive: true);
        }
        using var parent = StoreRig.Open(_home, tweak: seams => seams with { Env = new Dictionary<string, string?>(extra.Concat(_home.Env.Where(pair => !extra.ContainsKey(pair.Key))), StringComparer.Ordinal) });
        Assert.Equal(new[] { "body-left", "body-right" }, parent.PeekAll("shared").Select(message => message.Body).Order(StringComparer.Ordinal));
    }
}

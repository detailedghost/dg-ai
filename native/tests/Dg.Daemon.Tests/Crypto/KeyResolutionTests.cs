using System.Security.Cryptography;
using Dg.Core.Json;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.Crypto;

public sealed class KeyResolutionTests : IDisposable
{
    private static readonly JsValue Texts = FixtureJson.Load("crypto", "key-resolution.json");

    private readonly string _root = Directory.CreateTempSubdirectory("dg-key-resolution-").FullName;

    private string KeyPath => Path.Combine(_root, "key");

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private static byte[] Random32() => RandomNumberGenerator.GetBytes(32);

    private static CryptoMeta MetaFor(byte[] kek, string source, byte[] dataKey) =>
        new(1, KeyFingerprint.Of(kek), source, DataKeyWrap.Wrap(kek, dataKey, RandomNumberGenerator.GetBytes(12)));

    private ResolvedKey Resolve(CryptoMeta? existing, KeyMode mode, IKeychainBackend? keychain = null) =>
        KeyResolution.Resolve(new ResolveDataKeyInput(existing, KeyPath, mode, keychain), ScriptedRandom.Counting());

    [Theory]
    [InlineData(null, KeyMode.Auto)]
    [InlineData("file", KeyMode.File)]
    [InlineData("keychain", KeyMode.Keychain)]
    [InlineData("auto", KeyMode.Auto)]
    [InlineData("bogus", KeyMode.Auto)]
    public void Resolve_KeySourceText_MapsToTheBunMode(string? raw, KeyMode expected) =>
        Assert.Equal(expected, KeyModes.Parse(raw));

    [Fact]
    public void Resolve_FreshFileMode_MintsA32ByteDataKeyAndNeverTouchesTheKeychain()
    {
        var keychain = new FakeKeychain(null);

        using var result = Resolve(null, KeyMode.File, keychain);

        Assert.True(result.Minted);
        Assert.Equal(32, result.DataKey.Length);
        Assert.Equal("file", result.Meta.KeySource);
        Assert.Equal(0, keychain.Count("lookup"));
        Assert.Empty(keychain.Stored);
        Assert.True(File.Exists(KeyPath));
    }

    [Fact]
    public void Resolve_FreshKeychainMode_StoresA32ByteKekInTheKeychain()
    {
        var keychain = new FakeKeychain(null);

        using var result = Resolve(null, KeyMode.Keychain, keychain);

        Assert.Equal("keychain", result.Meta.KeySource);
        Assert.Single(keychain.Stored);
        Assert.Equal(32, Convert.FromBase64String(keychain.Stored[0]).Length);
    }

    [Fact]
    public void Resolve_FreshAutoModeWithUnreachableKeychain_FallsBackToTheFileWithAWarning()
    {
        var keychain = new FakeKeychain(null, new FakeKeychainOptions { LookupUnreachable = true });

        using var result = Resolve(null, KeyMode.Auto, keychain);

        Assert.Equal("file", result.Meta.KeySource);
        Assert.Contains(result.Warnings, warning => warning.Contains("keychain", StringComparison.OrdinalIgnoreCase));
    }

    [Theory]
    [InlineData(KeyMode.Auto)]
    [InlineData(KeyMode.Keychain)]
    public void Resolve_FreshWithAnExistingKeychainEntry_RefusesToReplaceItAndNeverStores(KeyMode mode)
    {
        var keychain = new FakeKeychain(FakeKeychain.Secret);

        var thrown = Assert.Throws<KeychainEntryExistsException>(() => Resolve(null, mode, keychain));

        Assert.Empty(keychain.Stored);
        Assert.False(File.Exists(KeyPath));
        Assert.Equal("keychain", thrown.Backend);
        Assert.Equal(Texts.At("entryExists").Text("message"), thrown.Message);
    }

    [Fact]
    public void Resolve_FreshAutoModeWithAnAbsentKeychainEntry_StoresANewKey()
    {
        var keychain = new FakeKeychain(null);

        using var result = Resolve(null, KeyMode.Auto, keychain);

        Assert.Single(keychain.Stored);
        Assert.Equal("keychain", result.Meta.KeySource);
    }

    [Fact]
    public void Resolve_FreshKeychainModeWhenStoreIsUnreachable_ThrowsTheBunText()
    {
        var keychain = new FakeKeychain(null, new FakeKeychainOptions { StoreFails = true });

        var thrown = Assert.Throws<InvalidOperationException>(() => Resolve(null, KeyMode.Keychain, keychain));

        Assert.Equal(Texts.Text("keychainMintUnreachable"), thrown.Message);
    }

    [Fact]
    public void Resolve_ExistingRowWithMatchingFileKek_UnwrapsTheDataKey()
    {
        var kek = Random32();
        var dataKey = Random32();
        KeyFile.Mint(KeyPath, kek, KeyFingerprint.Of(kek));

        using var result = Resolve(MetaFor(kek, "file", dataKey), KeyMode.Auto);

        Assert.False(result.Minted);
        Assert.Equal(dataKey, result.DataKey.ToArray());
    }

    [Fact]
    public void Resolve_KeychainModeWithoutABackendAndAnExistingRow_NamesTheMissingBackend()
    {
        var kek = Random32();

        var thrown = Assert.Throws<InvalidOperationException>(() => Resolve(MetaFor(kek, "keychain", Random32()), KeyMode.Keychain));

        Assert.Equal(Texts.Text("keychainRequiresBackend"), thrown.Message);
    }

    [Fact]
    public void Resolve_RecordedKeyIdMatchesNoCandidate_RefusesNamingTheRecordedIdentity()
    {
        var recorded = Random32();
        var unrelated = Random32();
        KeyFile.Mint(KeyPath, unrelated, KeyFingerprint.Of(unrelated));

        var thrown = Assert.Throws<KeyResolutionRefusedException>(() => Resolve(MetaFor(recorded, "file", Random32()), KeyMode.Auto));

        Assert.Equal(KeyFingerprint.Of(recorded), thrown.RecordedKeyId);
        Assert.Equal("file", thrown.RecordedSource);
        var sample = Texts.At("refused");
        Assert.Equal(
            sample.Text("message").Replace(sample.Text("recordedKeyId"), thrown.RecordedKeyId, StringComparison.Ordinal),
            thrown.Message
        );
    }

    [Theory]
    [InlineData(KeyMode.Auto)]
    [InlineData(KeyMode.Keychain)]
    public void Resolve_UnreachableKeychainForARecordedKeychainKey_NamesTheServiceAndDoesNotMint(KeyMode mode)
    {
        var recorded = Random32();
        var keychain = new FakeKeychain(null, new FakeKeychainOptions { LookupUnreachable = true });

        var thrown = Assert.Throws<KeychainUnreachableException>(() =>
            Resolve(MetaFor(recorded, "keychain", Random32()), mode, keychain));

        Assert.Equal(KeychainUnreachableException.Text("keychain", KeyFingerprint.Of(recorded)), thrown.Message);
        Assert.Contains(KeychainUnreachableException.Lead, thrown.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("no resolvable candidate matches", thrown.Message, StringComparison.Ordinal);
        var candidate = Assert.Single(thrown.Candidates, entry => entry.Source == "keychain");
        Assert.Equal(KeychainStatus.Unreachable, candidate.Status);
        Assert.Empty(keychain.Stored);
        Assert.Equal(0, keychain.Count("store"));
        Assert.False(File.Exists(KeyPath));
    }

    [Fact]
    public void Resolve_KeychainThatHoldsMalformedText_StaysAKeyIdMismatch()
    {
        var keychain = new FakeKeychain("not base64!");

        var thrown = Assert.Throws<KeyResolutionRefusedException>(() =>
            Resolve(MetaFor(Random32(), "keychain", Random32()), KeyMode.Keychain, keychain));

        Assert.Equal(new KeyCandidate("keychain", KeychainStatus.Found), Assert.Single(thrown.Candidates));
        Assert.Empty(keychain.Stored);
    }

    [Fact]
    public void Resolve_KeychainThatHoldsADifferentKey_StaysAKeyIdMismatchAndDoesNotMint()
    {
        var recorded = Random32();
        var keychain = new FakeKeychain(Convert.ToBase64String(Random32()));

        var thrown = Assert.Throws<KeyResolutionRefusedException>(() =>
            Resolve(MetaFor(recorded, "keychain", Random32()), KeyMode.Auto, keychain));

        Assert.Contains("no resolvable candidate matches", thrown.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(KeychainUnreachableException.Lead, thrown.Message, StringComparison.Ordinal);
        Assert.Empty(keychain.Stored);
        Assert.False(File.Exists(KeyPath));
    }

    [Fact]
    public void Resolve_AbsentKeychainForARecordedKeychainKey_StaysAKeyIdMismatch()
    {
        var recorded = Random32();
        var keychain = new FakeKeychain(null);

        var thrown = Assert.Throws<KeyResolutionRefusedException>(() =>
            Resolve(MetaFor(recorded, "keychain", Random32()), KeyMode.Keychain, keychain));

        Assert.Contains("no resolvable candidate matches", thrown.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(KeychainUnreachableException.Lead, thrown.Message, StringComparison.Ordinal);
        Assert.Empty(keychain.Stored);
    }

    [Fact]
    public void Resolve_FileModeWithARecordedKeychainSource_NeverProbesTheKeychain()
    {
        var recorded = Random32();
        var keychain = new FakeKeychain(Convert.ToBase64String(recorded));

        Assert.Throws<KeyResolutionRefusedException>(() =>
            Resolve(MetaFor(recorded, "keychain", Random32()), KeyMode.File, keychain));

        Assert.Equal(0, keychain.Count("lookup"));
    }

    [Fact]
    public void Resolve_ExistingRowWithMatchingKeychainKek_UnwrapsTheDataKey()
    {
        var kek = Random32();
        var dataKey = Random32();
        var keychain = new FakeKeychain(Convert.ToBase64String(kek));

        using var result = Resolve(MetaFor(kek, "keychain", dataKey), KeyMode.Keychain, keychain);

        Assert.Equal(dataKey, result.DataKey.ToArray());
        Assert.Empty(keychain.Stored);
    }

    [Fact]
    public void Dispose_ResolvedKey_ZeroesTheDataKeyBytes()
    {
        var result = Resolve(null, KeyMode.File);
        var key = result.DataKey;
        Assert.Contains(key.ToArray(), value => value != 0);

        result.Dispose();

        Assert.All(key.ToArray(), value => Assert.Equal(0, value));
    }

    [Fact]
    public void Resolve_ExistingMeta_UnwrapsTheSameDataKeyThatMintingProduced()
    {
        using var minted = Resolve(null, KeyMode.File);
        var expected = minted.DataKey.ToArray();

        using var again = Resolve(minted.Meta, KeyMode.File);

        Assert.False(again.Minted);
        Assert.Equal(expected, again.DataKey.ToArray());
    }

    [Fact]
    public void ToString_ResolvedKeyAndTheFileKeyRecord_NeverPrintKeyMaterial()
    {
        using var result = Resolve(null, KeyMode.File);
        var file = KeyFile.Read(KeyPath);
        var printed = new[] { result.ToString()!, result.Meta.ToString(), file.ToString(), KeychainLookup.Found(file.KeyBase64.Reveal()).ToString() };

        Assert.All(printed, text => Assert.DoesNotContain(file.KeyBase64.Reveal(), text, StringComparison.Ordinal));
        Assert.All(printed, text => Assert.DoesNotContain(Convert.ToBase64String(result.DataKey), text, StringComparison.Ordinal));
    }
}

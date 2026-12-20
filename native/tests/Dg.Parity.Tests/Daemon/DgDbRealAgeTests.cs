using System.Security.Cryptography;
using System.Runtime.Versioning;
using System.Text.Json;
using Dg.Core.Credentials;
using Dg.Core.Paths;
using Dg.Daemon.Crypto;
using Dg.Daemon.DgDb;
using Dg.Parity.Tests.Harness;
using Db = Dg.Daemon.DgDb.DgDb;

namespace Dg.Parity.Tests.Daemon;

[SupportedOSPlatform("linux")]
[SupportedOSPlatform("macos")]
public sealed class DgDbRealAgeTests : IDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(60);

    private readonly string _root = Directory.CreateTempSubdirectory("dg-dgdb-real-age-").FullName;

    private string UserHome => Path.Combine(_root, "user");

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private Dictionary<string, string?> HomeEnv(string age, string home) =>
        new(StringComparer.Ordinal)
        {
            ["HOME"] = UserHome,
            ["DG_HOME"] = home,
            ["DG_AGE_DIR"] = age,
            ["PATH"] = $"/usr/bin{Path.PathSeparator}/bin",
            ["NODE_ENV"] = "test",
        };

    private (string Home, string DekId, Dictionary<string, string?> Env) MakeHome(string age)
    {
        var home = Path.Combine(_root, "dg");
        Directory.CreateDirectory(UserHome);
        var env = HomeEnv(age, home);
        var made = RealAge.Run(
            FrontDoorHost.Shared.Bun,
            [Path.Combine(FrontDoorHost.Shared.RepoRoot, "scripts", "dgdb-parity-home.ts"), home],
            env
        );
        Assert.True(made.Code == 0, $"dgdb-parity-home.ts exited {made.Code}: {made.Stderr}");
        using var json = JsonDocument.Parse(made.Stdout);
        return (home, json.RootElement.GetProperty("dekId").GetString()!, env);
    }

    private static DgPaths PathsFor(IReadOnlyDictionary<string, string?> env, string userHome) =>
        DgPaths.Resolve(new DgPathSeams(DgPlatform.Linux, userHome, "/", env)).GetOrThrow();

    private static AgeIdentityReader ReaderFor(DgPaths paths, IReadOnlyDictionary<string, string?> env, string userHome) =>
        new(paths.StateDir, new KeychainSeams(DgPlatform.Linux, env, userHome) { BackendFor = _ => new NoKeychain() });

    [Fact]
    public void Unwrap_HomeMadeByTypeScriptWithRealAge_GivesTheSameDekAsEnsureDek()
    {
        var age = RealAge.Require();
        var (home, scriptId, env) = MakeHome(age);
        var paths = PathsFor(env, UserHome);
        var identity = ReaderFor(paths, env, UserHome).Read();
        Assert.Equal(AgeIdentitySource.File, identity!.Source);
        using var opened = Assert.IsType<DgDbOpened>(Db.Open(paths.DgDbPath, [])).Db;

        using var dek = new DekUnwrap(new AgeUnwrapper()).Unwrap(opened, identity.Value);

        Assert.Equal(home, Path.GetDirectoryName(paths.StateDir));
        Assert.Equal(32, dek.Bytes.Length);
        Assert.Equal(Assert.IsType<DgDbText>(opened.ReadMeta("dek_id")).Value, dek.KeyId);
        Assert.Equal(scriptId, dek.KeyId);
    }

    [Fact]
    public void Unwrap_IdentityFromTheEnvironmentFile_GivesTheSameDek()
    {
        var age = RealAge.Require();
        var (_, scriptId, env) = MakeHome(age);
        var paths = PathsFor(env, UserHome);
        var copy = Path.Combine(_root, "copy.key");
        File.Copy(Path.Combine(paths.StateDir, "identity.agekey"), copy);
        File.SetUnixFileMode(copy, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        env["DG_AGE_IDENTITY"] = copy;
        var identity = ReaderFor(paths, env, UserHome).Read();
        Assert.Equal(AgeIdentitySource.Env, identity!.Source);
        using var opened = Assert.IsType<DgDbOpened>(Db.Open(paths.DgDbPath, [])).Db;

        using var dek = new DekUnwrap(new AgeUnwrapper()).Unwrap(opened, identity.Value);

        Assert.Equal(scriptId, dek.KeyId);
    }

    private static (string Identity, string Recipient) KeyPair(string age, IReadOnlyDictionary<string, string?> env)
    {
        var made = RealAge.Run(Path.Combine(age, "age-keygen"), ["-pq"], env);
        Assert.Equal(0, made.Code);
        var lines = made.Stdout.Split('\n');
        var identity = lines.Single(line => line.StartsWith("AGE-SECRET-KEY-", StringComparison.Ordinal)).Trim();
        var recipient = lines.Single(line => line.StartsWith("# public key: ", StringComparison.Ordinal))["# public key: ".Length..].Trim();
        return (identity, recipient);
    }

    private byte[] WrapWithRealAge(string age, IReadOnlyDictionary<string, string?> env, byte[] plain, params string[] recipients)
    {
        var recipientFile = Path.Combine(_root, "recipients.txt");
        var plainFile = Path.Combine(_root, "plain.bin");
        var wrappedFile = Path.Combine(_root, "wrapped.age");
        File.WriteAllLines(recipientFile, recipients);
        File.WriteAllBytes(plainFile, plain);
        File.Delete(wrappedFile);
        var made = RealAge.Run(Path.Combine(age, "age"), ["-e", "-R", recipientFile, "-o", wrappedFile, plainFile], env);
        Assert.True(made.Code == 0, $"age -e exited {made.Code}: {made.Stderr}");
        return File.ReadAllBytes(wrappedFile);
    }

    [Fact]
    public void Unwrap_KeyWrappedByRealAgeToOneRecipient_OpensWithThatIdentityAndRefusesAnother()
    {
        var age = RealAge.Require();
        var env = HomeEnv(age, Path.Combine(_root, "dg"));
        var (identity, recipient) = KeyPair(age, env);
        var (other, _) = KeyPair(age, env);
        var plain = RandomNumberGenerator.GetBytes(32);
        var wrapped = WrapWithRealAge(age, env, plain, recipient);
        var unwrap = new DekUnwrap(new AgeUnwrapper());

        using var dek = unwrap.Unwrap(wrapped, new Secret(identity));
        var thrown = Assert.Throws<AgeException>(() => unwrap.Unwrap(wrapped, new Secret(other)));

        Assert.Equal(plain, dek.Bytes.ToArray());
        Assert.Equal("age decrypt failed: the age identity does not match any recipient", thrown.Message);
    }

    [Fact]
    public void Unwrap_KeyWrappedByRealAgeToTwoRecipients_OpensWithTheSecondAndWithTheFirst()
    {
        var age = RealAge.Require();
        var env = HomeEnv(age, Path.Combine(_root, "dg"));
        var (first, firstRecipient) = KeyPair(age, env);
        var (second, secondRecipient) = KeyPair(age, env);
        var plain = RandomNumberGenerator.GetBytes(32);
        var wrapped = WrapWithRealAge(age, env, plain, firstRecipient, secondRecipient);
        var unwrap = new DekUnwrap(new AgeUnwrapper());

        using var viaSecond = unwrap.Unwrap(wrapped, new Secret(second));
        using var viaFirst = unwrap.Unwrap(wrapped, new Secret(first));

        Assert.Equal(plain, viaSecond.Bytes.ToArray());
        Assert.Equal(plain, viaFirst.Bytes.ToArray());
    }

    [Fact]
    public void Unwrap_WrappedKeyThatIsNotAnAgeFile_FailsWithTheInvalidText()
    {
        var age = RealAge.Require();
        var (_, _, env) = MakeHome(age);
        var identity = ReaderFor(PathsFor(env, UserHome), env, UserHome).Require();

        var thrown = Assert.Throws<AgeException>(() => new DekUnwrap(new AgeUnwrapper()).Unwrap(new byte[100_000], identity.Value));

        Assert.Equal("age decrypt failed: the age data is not valid", thrown.Message);
    }

    private sealed class NoKeychain : IKeychainBackend
    {
        public string? SourceLabel => null;

        public KeychainLookup Lookup() => KeychainLookup.Absent;

        public StoreOutcome Store(string keyBase64) => StoreOutcome.Unreachable;

        public RemoveOutcome Remove() => RemoveOutcome.Unreachable;
    }
}

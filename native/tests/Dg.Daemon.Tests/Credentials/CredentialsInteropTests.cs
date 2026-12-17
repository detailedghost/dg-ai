using System.Diagnostics;
using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Crypto;
using Dg.Daemon.DgDb;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.DgDb;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Credentials;

public sealed class CredentialsInteropWriterTests
{
    public const string DirectoryVariable = "DG_DAEMON_INTEROP_DIR";

    public static TheoryData<string> Modes => new("file", "keychain");

    [Theory]
    [MemberData(nameof(Modes))]
    public void Write_Mode_LeavesAHomeThatBunReads(string mode)
    {
        var target = Environment.GetEnvironmentVariable(DirectoryVariable);
        var scratch = target is null ? Directory.CreateTempSubdirectory("dg-cred-interop-").FullName : null;
        var home = Path.Combine(target ?? scratch!, $"credentials-{mode}");
        Directory.CreateDirectory(home);
        try
        {
            using var seeded = new Home(mode);
            string token;
            string dbPath;
            using (var rig = CredentialsRig.Open(seeded.Store, tweak: seeded.Tweak))
            {
                var seed = FixtureJson.Load("credentials", "interop-seed.json");
                foreach (var row in seed.List("credentials"))
                    rig.Set(row.Text("name"), row.Text("value"), row.At("meta"));
                token = rig.CreateGrant(seed.Text("grantPrefix")).Reveal();
                dbPath = rig.DbPath;
            }
            SqliteConnection.ClearAllPools();
            File.Copy(seeded.Store.DbPath, Path.Combine(home, "daemon.db"), overwrite: true);
            File.Copy(dbPath, Path.Combine(home, "credentials.db"), overwrite: true);
            File.WriteAllText(Path.Combine(home, "grant-token"), token);
            if (mode == "file")
                File.Copy(seeded.Store.Paths.KeyPath, Path.Combine(home, "key"), overwrite: true);
            else
                File.WriteAllText(Path.Combine(home, "keychain-kek"), seeded.Keychain!.Value!);
            Assert.False(File.Exists(dbPath + "-wal"));
        }
        finally
        {
            if (scratch is not null)
                Directory.Delete(scratch, recursive: true);
        }
    }

    [Fact]
    public async Task Write_DgDbMode_LeavesALiveHomeThatBunReadsWithTheRealAge()
    {
        var ageDir = RealAge.Require();
        var bun = RealAge.Bun();
        Assert.SkipWhen(bun is null, "bun is not on PATH");
        var target = Environment.GetEnvironmentVariable(DirectoryVariable);
        var scratch = target is null ? Directory.CreateTempSubdirectory("dg-cred-interop-").FullName : null;
        var home = Path.Combine(target ?? scratch!, "credentials-dgdb");
        Directory.CreateDirectory(home);
        try
        {
            var made = await RealAge.RunBunAsync(
                bun!,
                ["run", RepoPaths.Combine("scripts", "dgdb-parity-home.ts"), "--live", home],
                new Dictionary<string, string> { ["DG_HOME"] = home, ["DG_AGE_DIR"] = ageDir, ["HOME"] = Path.Combine(home, "user") },
                TestContext.Current.CancellationToken
            );
            Assert.Contains("\"live\":true", made, StringComparison.Ordinal);
            var env = LiveEnv(home, ageDir);
            var paths = Dg.Core.Paths.DgPaths.Resolve(Dg.Core.Paths.DgPathSeams.Current(env)).GetOrThrow();
            var seed = FixtureJson.Load("credentials", "interop-seed.json");
            string token;
            using (var interpreter = CredentialsBootstrap.Open(paths, new CryptoMeta(1, "unused", "file", []), new StoreSeams(env)).Interpreter)
            {
                var poster = new NullPoster();
                foreach (var row in seed.List("credentials"))
                    Assert.IsType<CredentialsAcked>(interpreter.Run(new SetCredential(row.Text("name"), new Dg.Core.Credentials.Secret(row.Text("value")), row.At("meta"), TestStates.Epoch), poster));
                token = Assert.IsType<GrantCreated>(interpreter.Run(new CreateGrant(seed.Text("grantPrefix"), TestStates.Epoch), poster)).Token.Reveal();
            }
            SqliteConnection.ClearAllPools();
            File.WriteAllText(Path.Combine(home, "grant-token"), token);
            Assert.False(File.Exists(paths.CredentialsDbPath));
            Assert.False(File.Exists(paths.DgDbPath + "-wal"));
        }
        finally
        {
            if (scratch is not null)
                Directory.Delete(scratch, recursive: true);
        }
    }

    internal static Dictionary<string, string?> LiveEnv(string dgHome, string ageDir) =>
        new(StringComparer.Ordinal)
        {
            ["HOME"] = Path.Combine(dgHome, "user"),
            ["DG_HOME"] = dgHome,
            ["DG_KEY_SOURCE"] = "file",
            ["DG_AGE_DIR"] = ageDir,
            ["DG_AGE_IDENTITY"] = Path.Combine(dgHome, "state", "identity.agekey"),
            ["PATH"] = $"/usr/bin{Path.PathSeparator}/bin",
        };

    private sealed class Home : IDisposable
    {
        public Home(string mode)
        {
            Store = new StoreHome();
            Keychain = mode == "keychain" ? new FakeKeychain(null) : null;
        }

        public StoreHome Store { get; }

        public FakeKeychain? Keychain { get; }

        public StoreSeams Tweak(StoreSeams seams) =>
            Keychain is null
                ? seams
                : new StoreSeams(new Dictionary<string, string?>(seams.Env) { ["DG_KEY_SOURCE"] = "keychain" }) { Keychain = Keychain, Random = seams.Random, Time = seams.Time };

        public void Dispose() => Store.Dispose();
    }
}

public sealed class CredentialsBunInteropTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(120);

    public static TheoryData<string> Modes => new("file", "keychain");

    private static string? Bun() =>
        (Environment.GetEnvironmentVariable("PATH") ?? "")
            .Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries)
            .Select(dir => Path.Combine(dir, "bun"))
            .FirstOrDefault(File.Exists);

    [Theory]
    [MemberData(nameof(Modes))]
    public async Task Open_HomeThatBunWrote_ReadsEveryCredentialAndTheGrant(string mode)
    {
        var bun = Bun();
        Assert.SkipWhen(bun is null, "bun is not on PATH");
        using var home = new StoreHome();
        var dgHome = Path.Combine(home.Root, "bun-home");
        Directory.CreateDirectory(dgHome);
        var script = RepoPaths.Combine("pkg", "dg-daemon", "__tests__", "native", "credentials-interop-home.ts");
        var info = new ProcessStartInfo(bun!) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var arg in new[] { "run", script, "write", dgHome, mode })
            info.ArgumentList.Add(arg);
        info.Environment["DG_HOME"] = dgHome;
        info.Environment["HOME"] = Path.Combine(home.Root, "home");
        info.Environment["TMPDIR"] = Path.GetTempPath();
        using var process = Process.Start(info)!;
        var error = process.StandardError.ReadToEndAsync(TestContext.Current.CancellationToken);
        await process.WaitForExitAsync(TestContext.Current.CancellationToken).WaitAsync(Limit, TestContext.Current.CancellationToken);
        Assert.True(process.ExitCode == 0, await error);

        var paths = Dg.Core.Paths.DgPaths.Resolve(Dg.Core.Paths.DgPathSeams.Current(new Dictionary<string, string?> { ["DG_HOME"] = dgHome, ["HOME"] = Path.Combine(home.Root, "home") })).GetOrThrow();
        var kek = ReadMeta(paths.DbPath);
        var keychain = mode == "keychain" ? new FakeKeychain(File.ReadAllText(Path.Combine(dgHome, "keychain-kek"))) : null;
        var env = new Dictionary<string, string?> { ["DG_KEY_SOURCE"] = mode, ["HOME"] = Path.Combine(home.Root, "home"), ["DG_HOME"] = dgHome };
        var opened = CredentialsBootstrap.Open(paths, kek, new StoreSeams(env) { Keychain = keychain });
        using var interpreter = opened.Interpreter;
        var seed = FixtureJson.Load("credentials", "interop-seed.json");
        var poster = new NullPoster();

        foreach (var row in seed.List("credentials"))
        {
            var read = Assert.IsType<CredentialRead>(interpreter.Run(new GetCredential(row.Text("name")), poster));
            Assert.Equal(row.Text("value"), read.Record!.Value.Reveal());
            Assert.Equal(Encoding.UTF8.GetString(JsJson.Stringify(row.At("meta"))), Encoding.UTF8.GetString(JsJson.Stringify(read.Record.Meta)));
        }
        var token = File.ReadAllText(Path.Combine(dgHome, "grant-token"));
        var verified = Assert.IsType<GrantVerified>(interpreter.Run(new VerifyGrant(seed.Text("grantPrefix"), new Dg.Core.Credentials.Secret(token), TestStates.Epoch), poster));
        Assert.True(verified.Valid);
    }

    [Fact]
    public async Task Open_DgDbHomeThatBunWrote_ReadsEveryCredentialAndTheGrantWithTheRealAge()
    {
        var ageDir = RealAge.Require();
        var bun = Bun();
        Assert.SkipWhen(bun is null, "bun is not on PATH");
        using var home = new StoreHome();
        var dgHome = Path.Combine(home.Root, "bun-home");
        Directory.CreateDirectory(dgHome);
        await RealAge.RunBunAsync(
            bun!,
            ["run", RepoPaths.Combine("pkg", "dg-daemon", "__tests__", "native", "credentials-interop-home.ts"), "write", dgHome, "dgdb"],
            new Dictionary<string, string> { ["DG_HOME"] = dgHome, ["DG_AGE_DIR"] = ageDir, ["HOME"] = Path.Combine(dgHome, "user"), ["TMPDIR"] = Path.GetTempPath() },
            TestContext.Current.CancellationToken
        );
        var env = CredentialsInteropWriterTests.LiveEnv(dgHome, ageDir);
        var paths = Dg.Core.Paths.DgPaths.Resolve(Dg.Core.Paths.DgPathSeams.Current(env)).GetOrThrow();

        using var interpreter = CredentialsBootstrap.Open(paths, new CryptoMeta(1, "unused", "file", []), new StoreSeams(env)).Interpreter;

        var seed = FixtureJson.Load("credentials", "interop-seed.json");
        var poster = new NullPoster();
        foreach (var row in seed.List("credentials"))
        {
            var read = Assert.IsType<CredentialRead>(interpreter.Run(new GetCredential(row.Text("name")), poster));
            Assert.Equal(row.Text("value"), read.Record!.Value.Reveal());
            Assert.Equal(Encoding.UTF8.GetString(JsJson.Stringify(row.At("meta"))), Encoding.UTF8.GetString(JsJson.Stringify(read.Record.Meta)));
        }
        var token = File.ReadAllText(Path.Combine(dgHome, "grant-token"));
        Assert.True(Assert.IsType<GrantVerified>(interpreter.Run(new VerifyGrant(seed.Text("grantPrefix"), new Dg.Core.Credentials.Secret(token), TestStates.Epoch), poster)).Valid);
        Assert.False(Assert.IsType<GrantVerified>(interpreter.Run(new VerifyGrant(seed.Text("grantPrefix"), new Dg.Core.Credentials.Secret(token + "x"), TestStates.Epoch), poster)).Valid);
        Assert.False(File.Exists(paths.CredentialsDbPath));
    }

    private static CryptoMeta ReadMeta(string dbPath)
    {
        using var raw = RawDb.Open(dbPath);
        var row = Assert.Single(RawDb.Rows(raw, "SELECT format_version, key_id, key_source, wrapped_data_key FROM crypto_meta"));
        return new CryptoMeta(
            int.Parse(row["format_version"][2..], System.Globalization.CultureInfo.InvariantCulture),
            row["key_id"][2..],
            row["key_source"][2..],
            Convert.FromBase64String(row["wrapped_data_key"]["blob:".Length..])
        );
    }
}

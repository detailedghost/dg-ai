using System.Diagnostics;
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

    private static string RequireAge()
    {
        var dir = FindAgeDirectory();
        if (dir is not null && IsAtLeast140(dir))
            return dir;
        if (Environment.GetEnvironmentVariable("DG_REQUIRE_AGE") == "1")
            Assert.Fail("DG_REQUIRE_AGE=1 but no age 1.4.0 or later was found; set DG_AGE_DIR or put age 1.4.0 on PATH");
        Assert.Skip("age 1.4.0 or later is not installed");
        return "";
    }

    private static string? FindAgeDirectory()
    {
        if (Environment.GetEnvironmentVariable("DG_AGE_DIR") is { Length: > 0 } configured)
            return File.Exists(Path.Combine(configured, "age")) && File.Exists(Path.Combine(configured, "age-keygen"))
                ? configured
                : null;
        var age = ExecutableLookup.Which("age");
        var keygen = ExecutableLookup.Which("age-keygen");
        return age is not null && keygen is not null ? Path.GetDirectoryName(age) : null;
    }

    private static bool IsAtLeast140(string dir)
    {
        var result = Run(Path.Combine(dir, "age"), ["--version"], new Dictionary<string, string?>());
        return result.Code == 0
            && Version.TryParse(result.Stdout.Trim().TrimStart('v'), out var version)
            && version >= new Version(1, 4, 0);
    }

    private static (int Code, string Stdout, string Stderr) Run(
        string program,
        string[] args,
        IReadOnlyDictionary<string, string?> env,
        string? stdin = null
    )
    {
        var info = new ProcessStartInfo(program)
        {
            UseShellExecute = false,
            RedirectStandardInput = stdin is not null,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        foreach (var arg in args)
            info.ArgumentList.Add(arg);
        info.Environment.Clear();
        foreach (var (key, value) in env)
        {
            if (value is not null)
                info.Environment[key] = value;
        }
        using var process = Process.Start(info)!;
        if (stdin is not null)
        {
            process.StandardInput.Write(stdin);
            process.StandardInput.Close();
        }
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        Assert.True(process.WaitForExit(Limit), $"{Path.GetFileName(program)} did not finish");
        return (process.ExitCode, stdout.Result, stderr.Result);
    }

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
        var made = Run(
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
        var age = RequireAge();
        var (home, scriptId, env) = MakeHome(age);
        var paths = PathsFor(env, UserHome);
        var identity = ReaderFor(paths, env, UserHome).Read();
        Assert.Equal(AgeIdentitySource.File, identity!.Source);
        using var opened = Assert.IsType<DgDbOpened>(Db.Open(paths.DgDbPath, [])).Db;

        using var dek = new DekUnwrap(new AgeRunner(env)).Unwrap(opened, identity.Value);

        Assert.Equal(home, Path.GetDirectoryName(paths.StateDir));
        Assert.Equal(32, dek.Bytes.Length);
        Assert.Equal(Assert.IsType<DgDbText>(opened.ReadMeta("dek_id")).Value, dek.KeyId);
        Assert.Equal(scriptId, dek.KeyId);
    }

    [Fact]
    public void Unwrap_IdentityFromTheEnvironmentFile_GivesTheSameDek()
    {
        var age = RequireAge();
        var (_, scriptId, env) = MakeHome(age);
        var paths = PathsFor(env, UserHome);
        var copy = Path.Combine(_root, "copy.key");
        File.Copy(Path.Combine(paths.StateDir, "identity.agekey"), copy);
        File.SetUnixFileMode(copy, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        env["DG_AGE_IDENTITY"] = copy;
        var identity = ReaderFor(paths, env, UserHome).Read();
        Assert.Equal(AgeIdentitySource.Env, identity!.Source);
        using var opened = Assert.IsType<DgDbOpened>(Db.Open(paths.DgDbPath, [])).Db;

        using var dek = new DekUnwrap(new AgeRunner(env)).Unwrap(opened, identity.Value);

        Assert.Equal(scriptId, dek.KeyId);
    }

    [Fact]
    public void Unwrap_ADifferentIdentityMadeAtTestTime_FailsWithTheFirstStderrLineAndNoBytes()
    {
        var age = RequireAge();
        var (_, _, env) = MakeHome(age);
        var paths = PathsFor(env, UserHome);
        var made = Run(Path.Combine(age, "age-keygen"), ["-pq"], env);
        Assert.Equal(0, made.Code);
        var other = made.Stdout.Split('\n').Single(line => line.StartsWith("AGE-SECRET-KEY-", StringComparison.Ordinal)).Trim();
        using var opened = Assert.IsType<DgDbOpened>(Db.Open(paths.DgDbPath, [])).Db;

        var thrown = Assert.Throws<AgeException>(() => new DekUnwrap(new AgeRunner(env)).Unwrap(opened, new Secret(other)));

        Assert.StartsWith("age decrypt failed: ", thrown.Message, StringComparison.Ordinal);
        Assert.True(thrown.Message.Length > "age decrypt failed: ".Length);
        Assert.DoesNotContain('\n', thrown.Message);
        Assert.DoesNotContain(other, thrown.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Unwrap_WrappedKeyThatIsNotAnAgeFile_FailsWithTheFirstStderrLineEvenWhenAgeNeverReadsStdin()
    {
        var age = RequireAge();
        var (_, _, env) = MakeHome(age);
        var identity = ReaderFor(PathsFor(env, UserHome), env, UserHome).Require();

        var unwrap = new DekUnwrap(new AgeRunner(env));

        var thrown = Assert.Throws<AgeException>(() => unwrap.Unwrap(new byte[100_000], identity.Value));

        Assert.StartsWith("age decrypt failed: ", thrown.Message, StringComparison.Ordinal);
        Assert.True(thrown.Message.Length > "age decrypt failed: ".Length);
        Assert.DoesNotContain('\n', thrown.Message);
    }

    private sealed class NoKeychain : IKeychainBackend
    {
        public string? SourceLabel => null;

        public KeychainLookup Lookup() => KeychainLookup.Absent;

        public StoreOutcome Store(string keyBase64) => StoreOutcome.Unreachable;

        public RemoveOutcome Remove() => RemoveOutcome.Unreachable;
    }
}

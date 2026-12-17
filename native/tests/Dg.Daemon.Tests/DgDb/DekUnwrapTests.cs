using System.Security.Cryptography;
using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.DgDb;
using Db = Dg.Daemon.DgDb.DgDb;

namespace Dg.Daemon.Tests.DgDb;

public sealed class DekUnwrapTests : IDisposable
{
    private static readonly JsValue Age = AgeTestKit.Identity.At("age");

    private readonly string _root = Directory.CreateTempSubdirectory("dg-dek-unwrap-").FullName;
    private readonly Secret _identity = new(AgeTestKit.IdentityLine());
    private readonly byte[] _wrapped = [0x61, 0x67, 0x65, 0x2d, 0x00, 0x01, 0x02, 0xfe, 0xff];

    private string DbPath => Path.Combine(_root, "state", "dg.db");

    public void Dispose()
    {
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
        Directory.Delete(_root, recursive: true);
    }

    private static void Posix() => Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake age is a POSIX shell script");

    private static string ExpectedId(byte[] dek) =>
        Convert.ToHexStringLower(HMACSHA256.HashData("dg-dek-id-v1"u8, dek))[..16];

    private Db OpenDb(string? wrappedHex, string? id)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(DbPath)!);
        using (var raw = RawDb.Create(DbPath))
        {
            foreach (var row in AgeTestKit.Core.List("master"))
                RawDb.Run(raw, row.Text("sql"));
            RawDb.Run(raw, "INSERT INTO schema_migrations (domain, version, updated_at) VALUES ('core', 1, 0)");
            if (wrappedHex is not null)
                RawDb.Run(raw, $"INSERT INTO core_meta (key, value) VALUES ('dek_wrapped', x'{wrappedHex}')");
            if (id is not null)
                RawDb.Run(raw, $"INSERT INTO core_meta (key, value) VALUES ('dek_id', '{id}')");
        }
        return Assert.IsType<DgDbOpened>(Db.Open(DbPath, [])).Db;
    }

    private sealed class StubRunner(Func<IReadOnlyList<string>, string?, AgeResult> run) : IAgeRunner
    {
        public AgeResult Run(IReadOnlyList<string> arguments, string? stdin) => run(arguments, stdin);
    }

    private static DekUnwrap Unwrapper(FakeTool tool) => new(new AgeRunner(AgeTestKit.DirEnv(tool)));

    private static string FolderOf(IReadOnlyList<string> arguments) => Path.GetDirectoryName(arguments[3])!;

    [Fact]
    public void Unwrap_DgDbWithAWrappedKey_ReturnsThe32BytesWhoseKeyIdIsTheStoredId()
    {
        Posix();
        using var tool = new FakeTool("age", AgeTestKit.Recording);
        var fakeDek = Encoding.ASCII.GetBytes(AgeTestKit.FakeDek);
        using var db = OpenDb(Convert.ToHexString(_wrapped), ExpectedId(fakeDek));

        using var dek = Unwrapper(tool).Unwrap(db, _identity);

        Assert.Equal(fakeDek, dek.Bytes.ToArray());
        Assert.Equal(32, dek.Bytes.Length);
        Assert.Equal(Assert.IsType<DgDbText>(db.ReadMeta("dek_id")).Value, dek.KeyId);
    }

    [Fact]
    public void KeyId_FixtureRows_EqualTheIdsTheTypeScriptStoresWithTheSameKey()
    {
        foreach (var row in AgeTestKit.Identity.List("keyIds"))
            Assert.Equal(row.Text("id"), DekUnwrap.KeyId(Convert.FromHexString(row.Text("testOnlyDekHex"))));
    }

    [Fact]
    public void Unwrap_RecordedChild_GetsExactlyTheArgumentsAndTheIdentityOnlyOnStdin()
    {
        Posix();
        using var tool = new FakeTool("age", AgeTestKit.Recording);

        using var dek = Unwrapper(tool).Unwrap(_wrapped, _identity);

        var file = tool.Recorded("file.txt");
        Assert.Equal($"-d\n-i\n-\n{file}\n", tool.Argv);
        Assert.Equal(_identity.Reveal() + "\n", tool.Stdin);
        Assert.DoesNotContain(_identity.Reveal(), tool.Argv, StringComparison.Ordinal);
        Assert.DoesNotContain(_identity.Reveal(), tool.Recorded("env.txt"), StringComparison.Ordinal);
        Assert.DoesNotContain("AGE-SECRET", tool.Recorded("env.txt") + tool.Argv, StringComparison.Ordinal);
        Assert.StartsWith(Path.GetTempPath(), file, StringComparison.Ordinal);
        Assert.Equal(Path.Combine(Path.GetDirectoryName(file)!, "in.age"), file);
        Assert.StartsWith("dg-age-", Path.GetFileName(Path.GetDirectoryName(file)!), StringComparison.Ordinal);
    }

    [Fact]
    public void Unwrap_RecordedChild_ReadsTheWrappedBytesFromTheFile()
    {
        Posix();
        using var tool = new FakeTool("age", AgeTestKit.Recording);

        using var dek = Unwrapper(tool).Unwrap(_wrapped, _identity);

        Assert.Equal(_wrapped, File.ReadAllBytes(Path.Combine(tool.Directory, "seen.age")));
    }

    [Fact]
    public void Unwrap_WhileAgeRuns_TheFileIsMode0600AndItsFolderIsMode0700()
    {
        Posix();
        using var tool = new FakeTool("age", AgeTestKit.Recording);

        using var dek = Unwrapper(tool).Unwrap(_wrapped, _identity);

        Assert.Equal("600", tool.Recorded("file-mode.txt").Trim());
        Assert.Equal("700", tool.Recorded("dir-mode.txt").Trim());
    }

    [Fact]
    public void Unwrap_AfterASuccessfulRun_TheTempFolderIsGone()
    {
        Posix();
        using var tool = new FakeTool("age", AgeTestKit.Recording);

        using var dek = Unwrapper(tool).Unwrap(_wrapped, _identity);

        Assert.False(Directory.Exists(Path.GetDirectoryName(tool.Recorded("file.txt"))));
    }

    [Fact]
    public void Unwrap_AgeThatNeverExits_IsKilledAfterTheLimitAndTheTempFolderIsGone()
    {
        Posix();
        using var tool = new FakeTool("age", AgeTestKit.Hanging);
        var runner = new AgeRunner(AgeTestKit.DirEnv(tool, ("DG_AGE_TIMEOUT_MS", "3000")));

        var thrown = Assert.Throws<AgeException>(() => new DekUnwrap(runner).Unwrap(_wrapped, _identity));

        Assert.Equal("age did not finish within 3 seconds and was stopped", thrown.Message);
        var file = tool.Recorded("file.txt");
        Assert.NotEmpty(file);
        Assert.False(Directory.Exists(Path.GetDirectoryName(file)));
    }

    [Fact]
    public void Unwrap_WrongIdentity_FailsWithTheFirstStderrLineAndReturnsNoBytes()
    {
        Posix();
        var failure = Age.At("exitFailure");
        using var tool = new FakeTool("age", "#!/bin/sh\n/bin/cat \"$DIR/stderr.txt\" >&2\nprintf partial\nexit 1\n");
        File.WriteAllText(Path.Combine(tool.Directory, "stderr.txt"), failure.Text("stderr"));

        var thrown = Assert.Throws<AgeException>(() => Unwrapper(tool).Unwrap(_wrapped, _identity));

        Assert.Equal(failure.Text("text"), thrown.Message);
        Assert.Equal("age decrypt failed: first line", thrown.Message);
    }

    [Fact]
    public void Unwrap_ExitWithNoStderr_FailsWithTheBareColonText()
    {
        Posix();
        using var tool = new FakeTool("age", "#!/bin/sh\nexit 1\n");

        var thrown = Assert.Throws<AgeException>(() => Unwrapper(tool).Unwrap(_wrapped, _identity));

        Assert.Equal("age decrypt failed: ", thrown.Message);
    }

    [Fact]
    public void Unwrap_AgeThatEchoesTheIdentityToStderr_NeverPutsTheIdentityInTheErrorText()
    {
        Posix();
        using var tool = new FakeTool("age", "#!/bin/sh\n/bin/cat >&2\nexit 1\n");

        var thrown = Assert.Throws<AgeException>(() => Unwrapper(tool).Unwrap(_wrapped, _identity));

        Assert.DoesNotContain(_identity.Reveal(), thrown.Message, StringComparison.Ordinal);
        Assert.StartsWith("age decrypt failed: ", thrown.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(31)]
    [InlineData(33)]
    [InlineData(5000)]
    [InlineData(100000)]
    public void Unwrap_OutputOfAnotherLength_FailsWithTheFixtureText(int length)
    {
        Posix();
        using var tool = new FakeTool("age", $"#!/bin/sh\nif [ {length} -gt 0 ]; then head -c {length} /dev/zero; fi\n");

        var thrown = Assert.Throws<AgeException>(() => Unwrapper(tool).Unwrap(_wrapped, _identity));

        Assert.Equal(Age.Text("wrongLength"), thrown.Message);
    }

    [Theory]
    [InlineData(31)]
    [InlineData(33)]
    public void Unwrap_RunnerOutputOfAnotherLength_FailsWithTheFixtureTextAndZeroesTheBuffer(int length)
    {
        var buffer = new byte[length];
        Array.Fill(buffer, (byte)7);
        var runner = new StubRunner((_, _) => new AgeResult(0, buffer, ""));

        var thrown = Assert.Throws<AgeException>(() => new DekUnwrap(runner).Unwrap(_wrapped, _identity));

        Assert.Equal(Age.Text("wrongLength"), thrown.Message);
        Assert.All(buffer, value => Assert.Equal(0, value));
    }

    [Fact]
    public void Unwrap_RunnerExitsNonZeroWithOutput_ZeroesTheBufferAndReturnsNothing()
    {
        var buffer = new byte[32];
        Array.Fill(buffer, (byte)9);
        var runner = new StubRunner((_, _) => new AgeResult(1, buffer, "boom\n"));

        var thrown = Assert.Throws<AgeException>(() => new DekUnwrap(runner).Unwrap(_wrapped, _identity));

        Assert.Equal("age decrypt failed: boom", thrown.Message);
        Assert.All(buffer, value => Assert.Equal(0, value));
    }

    [Fact]
    public void Unwrap_RunnerReportsOverflow_FailsWithTheWrongLengthText()
    {
        var buffer = new byte[16];
        var runner = new StubRunner((_, _) => new AgeResult(137, buffer, "") { Overflowed = true });

        var thrown = Assert.Throws<AgeException>(() => new DekUnwrap(runner).Unwrap(_wrapped, _identity));

        Assert.Equal(Age.Text("wrongLength"), thrown.Message);
    }

    [Fact]
    public void Unwrap_RunnerThrows_TheTempFolderIsStillRemoved()
    {
        string? folder = null;
        var runner = new StubRunner(
            (arguments, _) =>
            {
                folder = FolderOf(arguments);
                Assert.True(Directory.Exists(folder));
                throw new AgeException("boom");
            }
        );

        Assert.Throws<AgeException>(() => new DekUnwrap(runner).Unwrap(_wrapped, _identity));

        Assert.NotNull(folder);
        Assert.False(Directory.Exists(folder));
    }

    [Fact]
    public void Unwrap_Success_ReturnsTheRunnerBufferAndDisposeZeroesIt()
    {
        var buffer = new byte[32];
        Array.Fill(buffer, (byte)5);
        var runner = new StubRunner((_, _) => new AgeResult(0, buffer, ""));

        var dek = new DekUnwrap(runner).Unwrap(_wrapped, _identity);
        Assert.Equal(Enumerable.Repeat((byte)5, 32), dek.Bytes.ToArray());
        dek.Dispose();

        Assert.All(buffer, value => Assert.Equal(0, value));
        dek.Dispose();
    }

    [Fact]
    public void Unwrap_Call_PassesTheIdentityLineAndANewlineAsTheOnlyStdin()
    {
        string? seen = null;
        IReadOnlyList<string>? args = null;
        var runner = new StubRunner(
            (arguments, stdin) =>
            {
                seen = stdin;
                args = arguments;
                return new AgeResult(0, new byte[32], "");
            }
        );

        new DekUnwrap(runner).Unwrap(_wrapped, _identity).Dispose();

        Assert.Equal(_identity.Reveal() + "\n", seen);
        Assert.Equal(["-d", "-i", "-"], args!.Take(3));
        Assert.EndsWith("in.age", args!.ElementAt(3), StringComparison.Ordinal);
    }

    [Fact]
    public void Unwrap_DgDbWithNoWrappedKey_FailsWithTheInstallText()
    {
        using var db = OpenDb(null, null);
        var runner = new StubRunner((_, _) => throw new InvalidOperationException("age must not run"));

        var thrown = Assert.Throws<AgeException>(() => new DekUnwrap(runner).Unwrap(db, _identity));

        Assert.Equal("dg.db holds no wrapped data key; run the install step first", thrown.Message);
    }

    [Fact]
    public void Unwrap_DgDbWrappedKeyStoredAsText_FailsWithTheNoWrappedKeyTextAndAgeDoesNotRun()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(DbPath)!);
        using (var raw = RawDb.Create(DbPath))
        {
            foreach (var row in AgeTestKit.Core.List("master"))
                RawDb.Run(raw, row.Text("sql"));
            RawDb.Run(raw, "INSERT INTO schema_migrations (domain, version, updated_at) VALUES ('core', 1, 0)");
            RawDb.Run(raw, "INSERT INTO core_meta (key, value) VALUES ('dek_wrapped', 'not a blob')");
        }
        using var db = Assert.IsType<DgDbOpened>(Db.Open(DbPath, [])).Db;
        var runner = new StubRunner((_, _) => throw new InvalidOperationException("age must not run"));

        var thrown = Assert.Throws<AgeException>(() => new DekUnwrap(runner).Unwrap(db, _identity));

        Assert.Equal(Age.Text("noWrappedKey"), thrown.Message);
    }

    [Fact]
    public void UnwrappedDek_ToString_ShowsNoKeyByte()
    {
        var buffer = Encoding.ASCII.GetBytes(AgeTestKit.FakeDek);
        using var dek = new UnwrappedDek(buffer);

        var text = dek.ToString();

        Assert.DoesNotContain("1234", text, StringComparison.Ordinal);
        Assert.DoesNotContain(Convert.ToHexStringLower(buffer), text, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(Convert.ToBase64String(buffer), text, StringComparison.Ordinal);
    }

    [Fact]
    public void Unwrap_NullArguments_Throw()
    {
        var unwrap = new DekUnwrap(new StubRunner((_, _) => new AgeResult(0, new byte[32], "")));

        Assert.Throws<ArgumentNullException>(() => unwrap.Unwrap(_wrapped, null!));
        Assert.Throws<ArgumentNullException>(() => unwrap.Unwrap((Db)null!, _identity));
        Assert.Throws<ArgumentNullException>(() => new DekUnwrap(null!));
    }

    [Fact]
    public void Source_ReadsNoProcessEnvironmentAndStartsNoBareProgram()
    {
        var source = string.Concat(
            Directory.GetFiles(RepoPaths.Combine("native", "src", "Dg.Daemon", "DgDb"), "*.cs").Select(File.ReadAllText)
        );

        Assert.DoesNotContain("GetEnvironmentVariable", source, StringComparison.Ordinal);
        Assert.DoesNotContain("Process.Start", source, StringComparison.Ordinal);
        Assert.DoesNotContain("System.Reflection", source, StringComparison.Ordinal);
    }
}

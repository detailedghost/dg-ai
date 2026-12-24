using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text;
using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Daemon.Crypto;
using Dg.Daemon.DgDb;

namespace Dg.Daemon.Tests.DgDb;

public sealed class AgeIdentityReaderTests : IDisposable
{
    private static readonly JsValue Texts = AgeTestKit.Identity.At("identity");

    private readonly string _root = Directory.CreateTempSubdirectory("dg-age-identity-").FullName;

    private string StateDir => Path.Combine(_root, "state");

    private string IdentityFile => Path.Combine(StateDir, "identity.agekey");

    private string Mark => Path.Combine(StateDir, "identity.in-keychain");

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private static void Posix() => Assert.SkipWhen(OperatingSystem.IsWindows(), "file modes and shell tools are POSIX");

    private static string Encoded(string identity) => Convert.ToBase64String(Encoding.UTF8.GetBytes(identity));

    private static readonly UnixFileMode OwnerOnly = UnixFileMode.UserRead | UnixFileMode.UserWrite;

    private string Write(string path, string text, UnixFileMode mode)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, text);
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, mode);
        return path;
    }

    private AgeIdentityReader Reader(Dictionary<string, string?> env, IKeychainBackend? keychain) =>
        new(StateDir, AgeTestKit.Seams(env, _ => keychain ?? new FakeKeychain(null)));

    private static Dictionary<string, string?> NoEnv() => new() { ["PATH"] = "/usr/bin" };

    [Fact]
    public void Read_EnvironmentFile_IsReadFirstAndNoKeychainIsBuilt()
    {
        Posix();
        var identity = AgeTestKit.IdentityLine();
        var file = Write(Path.Combine(_root, "custom.key"), "# created\n" + identity + "\n", OwnerOnly);
        var env = new Dictionary<string, string?> { ["DG_AGE_IDENTITY"] = file, ["NODE_ENV"] = "test" };
        var seams = AgeTestKit.Seams(env, _ => throw new InvalidOperationException("the keychain must not be built"));
        var reader = new AgeIdentityReader(StateDir, seams);

        var read = reader.Read();

        Assert.NotNull(read);
        Assert.Equal(AgeIdentitySource.Env, read.Source);
        Assert.Equal(identity, read.Value.Reveal());
    }

    [Fact]
    public void Read_EnvironmentFileUnderTestWithNativeBackends_NeverReachesTheRealKeychain()
    {
        Posix();
        var file = Write(Path.Combine(_root, "custom.key"), AgeTestKit.IdentityLine() + "\n", OwnerOnly);
        var set = new Dictionary<string, string?> { ["DG_AGE_IDENTITY"] = file, ["NODE_ENV"] = "test" };
        var unset = new Dictionary<string, string?> { ["NODE_ENV"] = "test" };

        Assert.Equal(AgeIdentitySource.Env, new AgeIdentityReader(StateDir, AgeTestKit.Seams(set)).Read()!.Source);
        Assert.Throws<RealKeychainInTestException>(() => new AgeIdentityReader(StateDir, AgeTestKit.Seams(unset)).Read());
    }

    [Fact]
    public void Read_WindowsPlatformUnderTest_RefusesTheRealDpapiBackend()
    {
        var env = new Dictionary<string, string?> { ["NODE_ENV"] = "test" };
        var seams = new KeychainSeams(DgPlatform.Windows, env, AgeTestKit.Home);

        Assert.Throws<RealKeychainInTestException>(() => new AgeIdentityReader(StateDir, seams).Read());
    }

    [Fact]
    public void Read_EmptyEnvironmentVariable_IsUnset()
    {
        Posix();
        Write(IdentityFile, AgeTestKit.IdentityLine() + "\n", OwnerOnly);
        var env = new Dictionary<string, string?> { ["DG_AGE_IDENTITY"] = "" };

        var read = Reader(env, null).Read();

        Assert.Equal(AgeIdentitySource.File, read!.Source);
    }

    [Fact]
    public void Read_EnvironmentFileMissing_ThrowsAndDoesNotFallThrough()
    {
        Posix();
        Write(IdentityFile, AgeTestKit.IdentityLine() + "\n", OwnerOnly);
        var env = new Dictionary<string, string?> { ["DG_AGE_IDENTITY"] = Path.Combine(_root, "absent.key") };
        var keychain = new FakeKeychain(Encoded(AgeTestKit.IdentityLine('Z')));

        var thrown = Assert.Throws<AgeIdentityException>(() => Reader(env, keychain).Read());

        Assert.Contains("absent.key", thrown.Message, StringComparison.Ordinal);
        Assert.Equal(0, keychain.Count("lookup"));
    }

    [Fact]
    public void Read_KeychainHoldsTheIdentity_DecodesTheBase64OfTheUtf8Line()
    {
        var identity = AgeTestKit.IdentityLine('Z');
        var keychain = new FakeKeychain(Encoded(identity + "\n"));
        Directory.CreateDirectory(StateDir);

        var read = Reader(NoEnv(), keychain).Read();

        Assert.Equal(AgeIdentitySource.Keychain, read!.Source);
        Assert.Equal(identity, read.Value.Reveal());
    }

    private static Dictionary<string, string?> FileSource() => new() { ["PATH"] = "/usr/bin", ["DG_KEY_SOURCE"] = "file" };

    [Fact]
    public void Read_FileKeySourceWithNoMark_BuildsNoKeychainBackend()
    {
        Posix();
        var identity = AgeTestKit.IdentityLine();
        Write(IdentityFile, identity + "\n", OwnerOnly);
        var keychain = new FakeKeychain(Encoded(AgeTestKit.IdentityLine('Z')));
        var built = 0;
        var reader = new AgeIdentityReader(
            StateDir,
            AgeTestKit.Seams(
                FileSource(),
                _ =>
                {
                    built++;
                    return keychain;
                }
            )
        );

        var read = reader.Read();

        Assert.Equal(AgeIdentitySource.File, read!.Source);
        Assert.Equal(identity, read.Value.Reveal());
        Assert.Equal(0, built);
        Assert.Empty(keychain.Calls);
    }

    [Fact]
    public void Read_FileKeySourceWithNoMarkAndNoFile_ReturnsNullWithoutTheKeychain()
    {
        var keychain = new FakeKeychain(Encoded(AgeTestKit.IdentityLine('Z')));

        Assert.Null(Reader(FileSource(), keychain).Read());
        Assert.Empty(keychain.Calls);
    }

    [Fact]
    public void Read_FileKeySourceWithTheMark_StillReadsTheKeychain()
    {
        var identity = AgeTestKit.IdentityLine('Z');
        Write(Mark, "marked\n", OwnerOnly);
        var keychain = new FakeKeychain(Encoded(identity));

        var read = Reader(FileSource(), keychain).Read();

        Assert.Equal(AgeIdentitySource.Keychain, read!.Source);
        Assert.Equal(identity, read.Value.Reveal());
    }

    [Fact]
    public void Read_FileKeySourceOnWindowsWithAnExistingDpapiFile_StillReadsTheKeychain()
    {
        var identity = AgeTestKit.IdentityLine('Z');
        Write(Path.Combine(StateDir, "identity.dpapi"), "blob", OwnerOnly);
        var keychain = new FakeKeychain(Encoded(identity));
        var seams = new KeychainSeams(DgPlatform.Windows, FileSource(), AgeTestKit.Home) { BackendFor = _ => keychain };

        var read = new AgeIdentityReader(StateDir, seams).Read();

        Assert.Equal(AgeIdentitySource.Keychain, read!.Source);
        Assert.Equal(1, keychain.Count("lookup"));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Read_WindowsWithADpapiFileAndAnIdentityFileAndNoMark_ReadsTheKeychainFirst(bool fileKeySource)
    {
        var stored = AgeTestKit.IdentityLine('Z');
        Write(Path.Combine(StateDir, "identity.dpapi"), "blob", OwnerOnly);
        Write(IdentityFile, AgeTestKit.IdentityLine() + "\n", OwnerOnly);
        var keychain = new FakeKeychain(Encoded(stored));
        var seams = new KeychainSeams(DgPlatform.Windows, fileKeySource ? FileSource() : NoEnv(), AgeTestKit.Home) { BackendFor = _ => keychain };

        var read = new AgeIdentityReader(StateDir, seams).Read();

        Assert.Equal(AgeIdentitySource.Keychain, read!.Source);
        Assert.Equal(stored, read.Value.Reveal());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Read_WindowsWithADpapiFileThatCannotBeReached_FailsInsteadOfReturningNothing(bool fileKeySource)
    {
        Write(Path.Combine(StateDir, "identity.dpapi"), "blob", OwnerOnly);
        var keychain = new FakeKeychain(null, new FakeKeychainOptions { LookupUnreachable = true });
        var seams = new KeychainSeams(DgPlatform.Windows, fileKeySource ? FileSource() : NoEnv(), AgeTestKit.Home) { BackendFor = _ => keychain };

        var thrown = Assert.Throws<AgeIdentityException>(() => new AgeIdentityReader(StateDir, seams).Read());

        Assert.True(thrown.KeychainUnreachable);
    }

    [Fact]
    public void Read_NotWindowsWithAStrayDpapiFileAndAnUnreachableKeychain_ReturnsNothing()
    {
        Write(Path.Combine(StateDir, "identity.dpapi"), "blob", OwnerOnly);
        var keychain = new FakeKeychain(null, new FakeKeychainOptions { LookupUnreachable = true });
        var seams = new KeychainSeams(DgPlatform.Linux, NoEnv(), AgeTestKit.Home) { BackendFor = _ => keychain };

        Assert.Null(new AgeIdentityReader(StateDir, seams).Read());
    }

    [Fact]
    public void Read_NotWindowsWithAStrayDpapiFileAndAnIdentityFileAndNoMark_ReadsTheIdentityFileFirst()
    {
        Posix();
        var identity = AgeTestKit.IdentityLine();
        Write(Path.Combine(StateDir, "identity.dpapi"), "blob", OwnerOnly);
        Write(IdentityFile, identity + "\n", OwnerOnly);
        var keychain = new FakeKeychain(Encoded(AgeTestKit.IdentityLine('Z')));
        var seams = new KeychainSeams(DgPlatform.Linux, NoEnv(), AgeTestKit.Home) { BackendFor = _ => keychain };

        var read = new AgeIdentityReader(StateDir, seams).Read();

        Assert.Equal(AgeIdentitySource.File, read!.Source);
        Assert.Equal(identity, read.Value.Reveal());
        Assert.Empty(keychain.Calls);
    }

    [Fact]
    public void Read_FileKeySourceOnWindowsWithNoDpapiFile_BuildsNoBackend()
    {
        var keychain = new FakeKeychain(Encoded(AgeTestKit.IdentityLine('Z')));
        var seams = new KeychainSeams(DgPlatform.Windows, FileSource(), AgeTestKit.Home) { BackendFor = _ => keychain };

        Assert.Null(new AgeIdentityReader(StateDir, seams).Read());
        Assert.Empty(keychain.Calls);
    }

    [Fact]
    public void Read_SampleStateFolders_AskTheKeychainForTheAccountInTheFixture()
    {
        Posix();
        foreach (var sample in AgeTestKit.Identity.List("accounts"))
        {
            var asked = new List<string>();
            var reader = new AgeIdentityReader(
                sample.Text("stateDir"),
                new KeychainSeams(DgPlatform.Linux, NoEnv(), sample.Text("home"))
                {
                    BackendFor = account =>
                    {
                        asked.Add(account);
                        return new FakeKeychain(null);
                    },
                }
            );

            Assert.Null(reader.Read());

            Assert.Equal([sample.Text("account")], asked);
        }
    }

    [Theory]
    [InlineData("not base64 at all !!!")]
    [InlineData("")]
    public void Read_KeychainValueThatIsNotBase64OfAnIdentity_FailsWithTheFixtureText(string stored)
    {
        var keychain = new FakeKeychain(stored);

        var thrown = Assert.Throws<AgeIdentityException>(() => Reader(NoEnv(), keychain).Read());

        Assert.Equal(Texts.Text("keychainNotPostQuantum"), thrown.Message);
    }

    [Fact]
    public void Read_KeychainHoldsAClassicIdentity_FailsWithTheFixtureText()
    {
        var keychain = new FakeKeychain(Encoded(AgeTestKit.ClassicLine()));

        var thrown = Assert.Throws<AgeIdentityException>(() => Reader(NoEnv(), keychain).Read());

        Assert.Equal(Texts.Text("keychainNotPostQuantum"), thrown.Message);
        Assert.DoesNotContain(AgeTestKit.ClassicLine(), thrown.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Read_KeychainAbsent_ReadsTheIdentityFile()
    {
        Posix();
        var identity = AgeTestKit.IdentityLine();
        Write(IdentityFile, "# created: now\n# public key: x\n" + identity + "\n", OwnerOnly);

        var read = Reader(NoEnv(), new FakeKeychain(null)).Read();

        Assert.Equal(AgeIdentitySource.File, read!.Source);
        Assert.Equal(identity, read.Value.Reveal());
    }

    [Fact]
    public void Read_KeychainAbsentAndTheMarkIsPresent_StillReadsTheFile()
    {
        Posix();
        Write(IdentityFile, AgeTestKit.IdentityLine() + "\n", OwnerOnly);
        Write(Mark, "marked\n", OwnerOnly);

        var read = Reader(NoEnv(), new FakeKeychain(null)).Read();

        Assert.Equal(AgeIdentitySource.File, read!.Source);
    }

    [Fact]
    public void Read_KeychainUnreachableAndTheMarkIsPresent_FailsAndDoesNotFallBackToTheFile()
    {
        Posix();
        Write(IdentityFile, AgeTestKit.IdentityLine() + "\n", OwnerOnly);
        Write(Mark, "marked\n", OwnerOnly);
        var keychain = new FakeKeychain(null, new FakeKeychainOptions { LookupUnreachable = true });

        var thrown = Assert.Throws<AgeIdentityException>(() => Reader(NoEnv(), keychain).Read());

        Assert.Equal(Texts.Text("keychainUnreachable"), thrown.Message);
        Assert.True(thrown.KeychainUnreachable);
    }

    [Fact]
    public void Read_KeychainThatThrows_IsUnreachableAndTheMarkStopsTheFallback()
    {
        Posix();
        Write(IdentityFile, AgeTestKit.IdentityLine() + "\n", OwnerOnly);
        Write(Mark, "marked\n", OwnerOnly);
        var keychain = new FakeKeychain(null, new FakeKeychainOptions { RejectWith = "backend exploded" });

        var thrown = Assert.Throws<AgeIdentityException>(() => Reader(NoEnv(), keychain).Read());

        Assert.Equal(Texts.Text("keychainUnreachable"), thrown.Message);
    }

    [Fact]
    public void Read_FileWithoutTheMark_WinsOverAnOldKeychainIdentityAndAsksNoKeychain()
    {
        Posix();
        var identity = AgeTestKit.IdentityLine();
        Write(IdentityFile, identity + "\n", OwnerOnly);
        var keychain = new FakeKeychain(Encoded(AgeTestKit.IdentityLine('Z')));

        var read = Reader(NoEnv(), keychain).Read();

        Assert.Equal(AgeIdentitySource.File, read!.Source);
        Assert.Equal(identity, read.Value.Reveal());
        Assert.Empty(keychain.Calls);
    }

    [Fact]
    public void Read_KeychainUnreachableWithoutTheMark_ReadsTheFile()
    {
        Posix();
        Write(IdentityFile, AgeTestKit.IdentityLine() + "\n", OwnerOnly);
        var keychain = new FakeKeychain(null, new FakeKeychainOptions { LookupUnreachable = true });

        Assert.Equal(AgeIdentitySource.File, Reader(NoEnv(), keychain).Read()!.Source);
    }

    [Fact]
    public void Read_NoKeychainValueAndNoFile_ReturnsNull()
    {
        Directory.CreateDirectory(StateDir);

        Assert.Null(Reader(NoEnv(), new FakeKeychain(null)).Read());
    }

    [Fact]
    public void Require_NoIdentityAnywhere_FailsWithTheFixtureText()
    {
        Directory.CreateDirectory(StateDir);

        var thrown = Assert.Throws<AgeException>(() => Reader(NoEnv(), new FakeKeychain(null)).Require());

        Assert.Equal(AgeTestKit.Identity.At("age").Text("noIdentity"), thrown.Message);
    }

    [Fact]
    public void Require_IdentityFound_ReturnsIt()
    {
        var identity = AgeTestKit.IdentityLine('Z');

        var read = Reader(NoEnv(), new FakeKeychain(Encoded(identity))).Require();

        Assert.Equal(identity, read.Value.Reveal());
    }

    [Fact]
    public void Read_WindowsPlatform_LooksForTheDpapiFileInTheStateFolder()
    {
        Posix();
        Write(Path.Combine(StateDir, "identity.dpapi"), "protected\n", OwnerOnly);
        Write(Mark, "marked\n", OwnerOnly);
        var seams = new KeychainSeams(DgPlatform.Windows, NoEnv(), AgeTestKit.Home);

        var thrown = Assert.Throws<AgeIdentityException>(() => new AgeIdentityReader(StateDir, seams).Read());

        Assert.Equal(Texts.Text("keychainUnreachable"), thrown.Message);
    }

    [Theory]
    [InlineData("644")]
    [InlineData("640")]
    [InlineData("400")]
    [InlineData("700")]
    [InlineData("666")]
    public void Read_FileWithAnotherMode_IsRefusedWithTheModeInOctal(string octal)
    {
        Posix();
        var mode = (UnixFileMode)Convert.ToInt32(octal, 8);
        Write(IdentityFile, AgeTestKit.IdentityLine() + "\n", mode);

        var thrown = Assert.Throws<AgeIdentityException>(() => Reader(NoEnv(), null).Read());

        Assert.Equal($"age identity {IdentityFile} has mode {octal}, expected 600; refusing to read it", thrown.Message);
    }

    [Fact]
    public void Read_FileMode644_FailsWithTheFixtureText()
    {
        Posix();
        Write(IdentityFile, AgeTestKit.IdentityLine() + "\n", (UnixFileMode)Convert.ToInt32(Texts.At("mode").Text("digits"), 8));

        var thrown = Assert.Throws<AgeIdentityException>(() => Reader(NoEnv(), null).Read());

        Assert.Equal(AgeTestKit.Expand(Texts.At("mode").Text("text"), IdentityFile), thrown.Message);
    }

    [Fact]
    public void Read_FileWithAPluginLineAnywhere_FailsWithTheFixtureText()
    {
        Posix();
        Write(IdentityFile, AgeTestKit.IdentityLine() + "\nAGE-PLUGIN-" + "FILLER-1\n", OwnerOnly);

        var thrown = Assert.Throws<AgeIdentityException>(() => Reader(NoEnv(), null).Read());

        Assert.Equal(AgeTestKit.Expand(Texts.Text("plugin"), IdentityFile), thrown.Message);
    }

    [Fact]
    public void Read_FileWithAClassicIdentity_FailsWithTheFixtureText()
    {
        Posix();
        Write(IdentityFile, AgeTestKit.ClassicLine() + "\n", OwnerOnly);

        var thrown = Assert.Throws<AgeIdentityException>(() => Reader(NoEnv(), null).Read());

        Assert.Equal(AgeTestKit.Expand(Texts.Text("notPostQuantum"), IdentityFile), thrown.Message);
        Assert.DoesNotContain(AgeTestKit.ClassicLine(), thrown.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Read_FileWithNoIdentityLine_FailsWithTheNotPostQuantumText()
    {
        Posix();
        Write(IdentityFile, "# only a comment\n", OwnerOnly);

        var thrown = Assert.Throws<AgeIdentityException>(() => Reader(NoEnv(), null).Read());

        Assert.Equal(AgeTestKit.Expand(Texts.Text("notPostQuantum"), IdentityFile), thrown.Message);
    }

    [Fact]
    public void Read_FileOverTheSizeLimit_IsRefusedAsNotAnIdentityFile()
    {
        Posix();
        Write(IdentityFile, AgeTestKit.IdentityLine() + "\n" + new string('#', 70_000) + "\n", OwnerOnly);

        var thrown = Assert.Throws<AgeIdentityException>(() => Reader(NoEnv(), null).Read());

        Assert.Equal(AgeTestKit.Expand(Texts.Text("notPostQuantum"), IdentityFile), thrown.Message);
    }

    [Fact]
    public void Read_FileThatStartsWithAByteOrderMark_ReturnsTheIdentityLikeTypeScriptTrim()
    {
        Posix();
        var identity = AgeTestKit.IdentityLine();
        Write(IdentityFile, "\uFEFF" + identity + "\n", OwnerOnly);

        Assert.Equal(identity, Reader(NoEnv(), null).Read()!.Value.Reveal());
    }

    [Fact]
    public void Read_KeychainValueThatStartsWithAByteOrderMark_ReturnsTheIdentity()
    {
        var identity = AgeTestKit.IdentityLine('Z');

        var read = Reader(NoEnv(), new FakeKeychain(Encoded("\uFEFF" + identity + "\n"))).Read();

        Assert.Equal(identity, read!.Value.Reveal());
    }

    [Fact]
    public void Read_OnlyTheFirstIdentityLineCounts()
    {
        Posix();
        Write(IdentityFile, AgeTestKit.ClassicLine() + "\n" + AgeTestKit.IdentityLine() + "\n", OwnerOnly);

        Assert.Throws<AgeIdentityException>(() => Reader(NoEnv(), null).Read());
    }

    [Fact]
    public void Read_FileWithCrlfLinesAndPadding_ReturnsTheTrimmedIdentity()
    {
        Posix();
        var identity = AgeTestKit.IdentityLine();
        Write(IdentityFile, "# created: now\r\n  " + identity + "  \r\n", OwnerOnly);

        Assert.Equal(identity, Reader(NoEnv(), null).Read()!.Value.Reveal());
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public async Task Read_FifoAtTheIdentityPath_IsRefusedWithoutBlocking()
    {
        Posix();
        Directory.CreateDirectory(StateDir);
        using (var mkfifo = Process.Start("mkfifo", IdentityFile)!)
            mkfifo.WaitForExit();

        var token = TestContext.Current.CancellationToken;
        var attempt = Task.Run(() => Assert.Throws<AgeIdentityException>(() => Reader(NoEnv(), null).Read()), token);

        Assert.Same(attempt, await Task.WhenAny(attempt, Task.Delay(TimeSpan.FromSeconds(10), token)));
        Assert.Contains("not a regular file", (await attempt).Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Read_DirectoryAtTheIdentityPath_IsRefused()
    {
        Directory.CreateDirectory(IdentityFile);

        var thrown = Assert.Throws<AgeIdentityException>(() => Reader(NoEnv(), null).Read());

        Assert.Contains("not a regular file", thrown.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void AgeIdentity_ToString_ShowsNoIdentityCharacter()
    {
        var identity = AgeTestKit.IdentityLine('Z');
        var record = new AgeIdentity(new Dg.Core.Credentials.Secret(identity), AgeIdentitySource.File);

        var text = record.ToString();

        Assert.DoesNotContain(identity, text, StringComparison.Ordinal);
        Assert.DoesNotContain("ZZZZ", text, StringComparison.Ordinal);
        Assert.DoesNotContain("AGE-SECRET", text, StringComparison.Ordinal);
    }

    [Fact]
    public void Constructor_NullArguments_Throw()
    {
        Assert.Throws<ArgumentNullException>(() => new AgeIdentityReader(null!, AgeTestKit.Seams(NoEnv())));
        Assert.Throws<ArgumentNullException>(() => new AgeIdentityReader(StateDir, null!));
    }

    private AgeIdentityReader EnvReader(string path) =>
        new(StateDir, AgeTestKit.Seams(new Dictionary<string, string?> { ["DG_AGE_IDENTITY"] = path, ["PATH"] = "/usr/bin" }, _ => throw new InvalidOperationException("no keychain")));

    [Fact]
    public void Read_EnvironmentFileThatDoesNotExist_GivesTheFixtureNotFoundText()
    {
        var path = Path.Combine(_root, "missing.key");

        var thrown = Assert.Throws<AgeIdentityException>(() => EnvReader(path).Read());

        Assert.Equal(AgeTestKit.Expand(Texts.Text("envMissing"), path), thrown.Message);
    }

    [Fact]
    public void Read_EnvironmentPathThatIsADirectory_GivesTheFixtureNotRegularText()
    {
        var path = Path.Combine(_root, "a-folder");
        Directory.CreateDirectory(path);

        var thrown = Assert.Throws<AgeIdentityException>(() => EnvReader(path).Read());

        Assert.Equal(AgeTestKit.Expand(Texts.Text("notRegular"), path), thrown.Message);
    }

    [Fact]
    public void Read_EnvironmentPathBelowARegularFile_GivesTheFixtureCannotReadText()
    {
        Posix();
        var plain = Write(Path.Combine(_root, "plain"), "x", OwnerOnly);
        var path = Path.Combine(plain, "identity.key");

        var thrown = Assert.Throws<AgeIdentityException>(() => EnvReader(path).Read());

        Assert.Equal(AgeTestKit.Expand(Texts.Text("cannotRead"), path), thrown.Message);
    }

    [Fact]
    public void Read_StateFolderThatIsARegularFile_GivesTheFixtureCannotReadText()
    {
        Posix();
        var plain = Write(StateDir, "x", OwnerOnly);

        var thrown = Assert.Throws<AgeIdentityException>(() => Reader(NoEnv(), null).Read());

        Assert.Equal(AgeTestKit.Expand(Texts.Text("cannotRead"), Path.Combine(plain, "identity.agekey")), thrown.Message);
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void Read_EnvironmentFileTheProcessCannotOpen_GivesTheFixtureCannotReadText()
    {
        Posix();
        Assert.SkipWhen(Environment.IsPrivilegedProcess, "a privileged process opens any file");
        var path = Write(Path.Combine(_root, "locked.key"), AgeTestKit.IdentityLine() + "\n", UnixFileMode.None);

        var thrown = Assert.Throws<AgeIdentityException>(() => EnvReader(path).Read());

        Assert.Equal(AgeTestKit.Expand(Texts.Text("cannotRead"), path), thrown.Message);
    }

    [Theory]
    [InlineData("\uFEFF", "")]
    [InlineData("", "\uFEFF")]
    [InlineData("\u00A0", "\u2028")]
    public void Read_SpaceThatJavaScriptTrimRemoves_IsRemovedFromTheLine(string before, string after)
    {
        Posix();
        var identity = AgeTestKit.IdentityLine();
        var path = Write(Path.Combine(_root, "spaced.key"), $"{before}{identity}{after}\n", OwnerOnly);

        Assert.Equal(identity, EnvReader(path).Read()!.Value.Reveal());
    }

    [Theory]
    [InlineData("\u0085", "")]
    [InlineData("", "\u0085")]
    [InlineData("", "\u001F")]
    [InlineData("\u001C", "")]
    [InlineData("", "\u200B")]
    [InlineData("", "\u180E")]
    public void Read_SpaceThatJavaScriptTrimKeeps_MakesTheLineNotPostQuantum(string before, string after)
    {
        Posix();
        var path = Write(Path.Combine(_root, "kept.key"), $"{before}{AgeTestKit.IdentityLine()}{after}\n", OwnerOnly);

        var thrown = Assert.Throws<AgeIdentityException>(() => EnvReader(path).Read());

        Assert.Equal(AgeTestKit.Expand(Texts.Text("notPostQuantum"), path), thrown.Message);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public void Read_KeychainValueNodeDecodes_GivesTheIdentity(bool unpadded, bool urlSafe)
    {
        var identity = AgeTestKit.IdentityLine('J');
        var value = Encoded(identity);
        if (unpadded)
            value = value.TrimEnd('=');
        if (urlSafe)
            value = value.Replace('+', '-').Replace('/', '_');

        Assert.Equal(identity, Reader(NoEnv(), new FakeKeychain(value)).Read()!.Value.Reveal());
    }

    [Fact]
    public void Read_KeychainValueWithSpacesAndLineBreaksInside_GivesTheIdentity()
    {
        var identity = AgeTestKit.IdentityLine();
        var value = Encoded(identity);

        var spaced = $" {value[..8]}\r\n{value[8..]}\n";

        Assert.Equal(identity, Reader(NoEnv(), new FakeKeychain(spaced)).Read()!.Value.Reveal());
    }

    [Fact]
    public void Fixture_HoldsNoIdentityShapedText()
    {
        var raw = File.ReadAllText(RepoPaths.Combine("pkg", "common", "fixtures", "dgdb", "identity.json"));

        Assert.DoesNotContain("AGE-SECRET-KEY-PQ", raw, StringComparison.Ordinal);
        Assert.DoesNotContain("AGE-SECRET-KEY-1", raw, StringComparison.Ordinal);
    }
}

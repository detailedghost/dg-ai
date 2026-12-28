using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.Crypto;

public sealed class KeychainBackendsTests
{
    private const string Home = "/home/someone";

    private const string Key = "ERERERERERERERERERERERERERERERERERERERER/+==";

    private static readonly JsValue Texts = FixtureJson.Load("crypto", "key-resolution.json");

    private static readonly IReadOnlyDictionary<string, string?> NoEnv = new Dictionary<string, string?>();

    private static readonly IReadOnlyDictionary<string, string?> UnderTest = new Dictionary<string, string?> { ["NODE_ENV"] = "test" };

    private const string FakeSecurity = """
        #!/bin/sh
        printf '%s\n' "$@" >> "$DIR/argv.txt"
        if [ "$1" = "-i" ]; then
            IFS= read -r line
            printf '%s\n' "$line" > "$DIR/stdin.txt"
            [ "$FAKE_MODE" = "fail" ] && { echo "security: failed" >&2; exit 1; }
            [ "$FAKE_MODE" = "silent-fail" ] && { echo "security: SecKeychainItemCreateFromContent failed" >&2; exit 0; }
            exit 0
        fi
        if [ "$1" = "find-generic-password" ]; then
            [ "$FAKE_MODE" = "silent-fail" ] && { echo "The specified item could not be found in the keychain." >&2; exit 44; }
            [ "$FAKE_MODE" = "stale" ] && { echo "b2xkLWtleQ=="; exit 0; }
            [ "$FAKE_MODE" = "absent" ] && { echo "The specified item could not be found in the keychain." >&2; exit 44; }
            [ "$FAKE_MODE" = "broken" ] && { echo "security: User interaction is not allowed." >&2; exit 36; }
            IFS= read -r line < "$DIR/stdin.txt"
            printf '%s\n' "${line##* }"
            exit 0
        fi
        exit 2
        """;

    private const string FakeSecretTool = """
        #!/bin/sh
        printf '%s\n' "$@" >> "$DIR/argv.txt"
        if [ "$1" = "lookup" ]; then
            [ "$FAKE_MODE" = "absent" ] && exit 1
            [ "$FAKE_MODE" = "broken" ] && { echo "secret-tool: Cannot autolaunch D-Bus" >&2; exit 1; }
            echo "c3RvcmVkLWtleQ=="
            exit 0
        fi
        if [ "$1" = "store" ]; then
            IFS= read -r line
            printf '%s' "$line" > "$DIR/stdin.txt"
            [ "$FAKE_MODE" = "fail" ] && exit 1
            exit 0
        fi
        if [ "$1" = "clear" ]; then
            [ "$FAKE_MODE" = "fail" ] && exit 1
            exit 0
        fi
        exit 2
        """;

    private static DgPaths PathsFor(IReadOnlyDictionary<string, string?> env) =>
        DgPaths.Resolve(new DgPathSeams(DgPlatform.Linux, Home, "/", env)).GetOrThrow();

    private static IKeychainBackend Build(FakeKeychain current, FakeKeychain legacy)
    {
        var paths = PathsFor(NoEnv);
        var accounts = KeychainAccounts.ForPaths(paths, Home);
        var byAccount = new Dictionary<string, IKeychainBackend>(StringComparer.Ordinal)
        {
            [accounts.Current] = current,
            [accounts.Legacy] = legacy,
        };
        var seams = new KeychainSeams(DgPlatform.Linux, NoEnv, Home) { BackendFor = account => byAccount[account] };
        return KeychainBackends.ForPlatform(paths, seams)!;
    }

    [Fact]
    public void ForPlatform_CurrentAccountHoldsAKey_NeverAsksTheLegacyAccount()
    {
        var current = new FakeKeychain(FakeKeychain.Secret);
        var legacy = new FakeKeychain(FakeKeychain.OtherSecret);

        var lookup = Build(current, legacy).Lookup();

        Assert.Equal(KeychainStatus.Found, lookup.Status);
        Assert.Equal(FakeKeychain.Secret, lookup.Key!.Reveal());
        Assert.Empty(legacy.Calls);
    }

    [Fact]
    public void ForPlatform_CurrentAccountAbsent_FallsBackToTheLegacyAccountReadOnly()
    {
        var current = new FakeKeychain(null);
        var legacy = new FakeKeychain(FakeKeychain.Secret);

        var lookup = Build(current, legacy).Lookup();

        Assert.Equal(FakeKeychain.Secret, lookup.Key!.Reveal());
        Assert.Equal(0, current.Count("store") + current.Count("remove"));
        Assert.Equal(0, legacy.Count("store") + legacy.Count("remove"));
    }

    [Fact]
    public void ForPlatform_LegacyEntryDeletedBetweenTheTwoReads_ReturnsTheCurrentKey()
    {
        var current = new FakeKeychain(FakeKeychain.Secret, new FakeKeychainOptions { Reads = [KeychainLookup.Absent] });
        var legacy = new FakeKeychain(null);

        var lookup = Build(current, legacy).Lookup();

        Assert.Equal(FakeKeychain.Secret, lookup.Key!.Reveal());
        Assert.Equal(2, current.Count("lookup"));
    }

    [Fact]
    public void ForPlatform_BothAccountsAbsent_ReportsAbsent() =>
        Assert.Equal(KeychainStatus.Absent, Build(new FakeKeychain(null), new FakeKeychain(null)).Lookup().Status);

    [Fact]
    public void ForPlatform_CurrentAbsentAndLegacyUnreadable_ReportsUnreachableNotAbsent()
    {
        var legacy = new FakeKeychain(null, new FakeKeychainOptions { LookupUnreachable = true });

        Assert.Equal(KeychainStatus.Unreachable, Build(new FakeKeychain(null), legacy).Lookup().Status);
    }

    [Fact]
    public void ForPlatform_CurrentAccountUnreadable_ReportsUnreachable()
    {
        var current = new FakeKeychain(null, new FakeKeychainOptions { LookupUnreachable = true });

        Assert.Equal(KeychainStatus.Unreachable, Build(current, new FakeKeychain(FakeKeychain.Secret)).Lookup().Status);
    }

    [Fact]
    public void ForPlatform_StoreAndRemove_GoToTheCurrentAccountOnly()
    {
        var current = new FakeKeychain(null);
        var legacy = new FakeKeychain(FakeKeychain.Secret);
        var backend = Build(current, legacy);

        Assert.Equal(StoreOutcome.Stored, backend.Store(FakeKeychain.OtherSecret));
        Assert.Equal(RemoveOutcome.Removed, backend.Remove());

        Assert.Equal(new[] { "store", "remove" }, current.Calls);
        Assert.Empty(legacy.Calls);
        Assert.Equal(FakeKeychain.Secret, legacy.Value);
    }

    [Fact]
    public void ForPlatform_BackendThatThrows_IsReportedUnreachableWithoutTheMessage()
    {
        var current = new FakeKeychain(FakeKeychain.Secret, new FakeKeychainOptions { RejectWith = "boom " + FakeKeychain.Secret });
        var backend = Build(current, new FakeKeychain(null));

        Assert.Equal(KeychainStatus.Unreachable, backend.Lookup().Status);
        Assert.Equal(StoreOutcome.Unreachable, backend.Store(FakeKeychain.Secret));
        Assert.Equal(RemoveOutcome.Unreachable, backend.Remove());
    }

    [Fact]
    public void GuardedBackend_WorkingBackend_PassesResultsThrough()
    {
        var fake = new FakeKeychain(null);
        var guarded = GuardedBackend.Wrap(fake);

        Assert.Equal(StoreOutcome.Stored, guarded.Store(FakeKeychain.Secret));
        Assert.Equal(FakeKeychain.Secret, guarded.Lookup().Key!.Reveal());
        Assert.Equal(RemoveOutcome.Removed, guarded.Remove());
    }

    [Fact]
    public void ForPlatform_WindowsPlatform_UsesTheDpapiFileUnderTheDaemonDir()
    {
        var paths = PathsFor(NoEnv);
        var seams = new KeychainSeams(DgPlatform.Windows, NoEnv, Home);

        var backend = KeychainBackends.ForPlatform(paths, seams);

        Assert.Equal("dpapi-protected-file", backend!.SourceLabel);
        Assert.Equal(Path.Combine(paths.DaemonDir, "key.dpapi"), Assert.IsType<DpapiBackend>(backend).Path);
    }

    [Fact]
    public void Construct_SecretToolUnderTestEnvironment_Refuses()
    {
        var thrown = Assert.Throws<RealKeychainInTestException>(() => new SecretToolBackend("chat-store-kek", UnderTest));

        Assert.Equal(Texts.Text("realKeychainInTest").Replace("<BACKEND>", "secret-tool", StringComparison.Ordinal), thrown.Message);
    }

    [Fact]
    public void Construct_MacKeychainUnderTestEnvironment_Refuses()
    {
        var thrown = Assert.Throws<RealKeychainInTestException>(() => new MacKeychainBackend("chat-store-kek", UnderTest));

        Assert.Equal(Texts.Text("realKeychainInTest").Replace("<BACKEND>", "security", StringComparison.Ordinal), thrown.Message);
    }

    [Fact]
    public void Construct_DpapiUnderTestEnvironment_Refuses() =>
        Assert.Throws<RealKeychainInTestException>(() => new DpapiBackend("/tmp/key.dpapi", UnderTest));

    [Fact]
    public void ForPlatform_PlatformDefaultUnderTestEnvironment_Refuses()
    {
        var seams = new KeychainSeams(DgPlatform.Linux, UnderTest, Home);

        Assert.Throws<RealKeychainInTestException>(() => KeychainBackends.ForPlatform(PathsFor(UnderTest), seams));
    }

    [Fact]
    public void Store_MacKeychain_SendsTheAddCommandWithUpdateOnStdinAndKeepsTheKeyOffArgv()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake tool is a shell script");
        using var tool = new FakeTool("security", FakeSecurity);

        var outcome = new MacKeychainBackend("acct", tool.Env()).Store(Key);

        Assert.Equal(StoreOutcome.Stored, outcome);
        Assert.DoesNotContain(Key, tool.Argv, StringComparison.Ordinal);
        Assert.Equal("-i", tool.Argv.Split('\n')[0]);
        Assert.Equal($"add-generic-password -U -a acct -s {KeychainIdentity.Service} -w {Key}", tool.Stdin.Trim());
    }

    [Theory]
    [InlineData("fail")]
    [InlineData("silent-fail")]
    [InlineData("stale")]
    public void Store_MacKeychainFailingOrNotPersisted_ReturnsUnreachable(string mode)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake tool is a shell script");
        using var tool = new FakeTool("security", FakeSecurity);

        var outcome = new MacKeychainBackend("acct", tool.Env(mode)).Store(Key);

        Assert.Equal(StoreOutcome.Unreachable, outcome);
        Assert.DoesNotContain(Key, tool.Argv, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("a b", Key)]
    [InlineData("-T", Key)]
    [InlineData("acct", "AAAA AAAA")]
    [InlineData("acct", "AAAA\nAAAA")]
    public void Store_MacKeychainAccountOrKeyNeedingQuoting_NeverReachesSecurity(string account, string key)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake tool is a shell script");
        using var tool = new FakeTool("security", FakeSecurity);

        var outcome = new MacKeychainBackend(account, tool.Env()).Store(key);

        Assert.Equal(StoreOutcome.Unreachable, outcome);
        Assert.Equal(string.Empty, tool.Stdin);
    }

    [Fact]
    public void Store_MacKeychainKeyPastTheLengthCap_NeverReachesSecurity()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake tool is a shell script");
        using var tool = new FakeTool("security", FakeSecurity);

        var outcome = new MacKeychainBackend("acct", tool.Env()).Store(new string('A', 513));

        Assert.Equal(StoreOutcome.Unreachable, outcome);
        Assert.Equal(string.Empty, tool.Stdin);
    }

    [Theory]
    [InlineData(null, KeychainStatus.Found)]
    [InlineData("absent", KeychainStatus.Absent)]
    [InlineData("broken", KeychainStatus.Unreachable)]
    public void Lookup_MacKeychain_MapsTheSecurityResult(string? mode, KeychainStatus expected)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake tool is a shell script");
        using var tool = new FakeTool("security", FakeSecurity);
        File.WriteAllText(Path.Combine(tool.Directory, "stdin.txt"), $"add-generic-password -U -a acct -s dg-server -w {Key}\n");

        var lookup = new MacKeychainBackend("acct", tool.Env(mode)).Lookup();

        Assert.Equal(expected, lookup.Status);
        if (expected == KeychainStatus.Found)
            Assert.Equal(Key, lookup.Key!.Reveal());
    }

    [Theory]
    [InlineData(null, KeychainStatus.Found)]
    [InlineData("absent", KeychainStatus.Absent)]
    [InlineData("broken", KeychainStatus.Unreachable)]
    public void Lookup_SecretTool_MapsTheToolResult(string? mode, KeychainStatus expected)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake tool is a shell script");
        using var tool = new FakeTool("secret-tool", FakeSecretTool);

        var lookup = new SecretToolBackend("acct", tool.Env(mode)).Lookup();

        Assert.Equal(expected, lookup.Status);
        Assert.Equal(new[] { "lookup", "service", KeychainIdentity.Service, "account", "acct" }, tool.Argv.Split('\n', StringSplitOptions.RemoveEmptyEntries));
        if (expected == KeychainStatus.Found)
            Assert.Equal("c3RvcmVkLWtleQ==", lookup.Key!.Reveal());
    }

    [Theory]
    [InlineData("true", KeychainStatus.Unreachable)]
    [InlineData("false", KeychainStatus.Absent)]
    public void Lookup_SecretToolPrintsNothing_AsksWhetherTheDefaultCollectionIsLocked(string locked, KeychainStatus expected)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake tool is a shell script");
        using var tool = new FakeTool("secret-tool", FakeSecretTool);
        var gdbus = Path.Combine(tool.Directory, "gdbus");
        File.WriteAllText(
            gdbus,
            $$"""
            #!/bin/sh
            case "$*" in
                *ReadAlias*) echo "(objectpath '/org/freedesktop/secrets/collection/login',)" ;;
                *collection/login*Locked*) echo "(<{{locked}}>,)" ;;
                *) exit 1 ;;
            esac
            """
        );
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(gdbus, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);

        Assert.Equal(expected, new SecretToolBackend("acct", tool.Env("absent")).Lookup().Status);
    }

    [Fact]
    public void Store_SecretTool_PassesTheKeyOnStdinNeverOnArgv()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake tool is a shell script");
        using var tool = new FakeTool("secret-tool", FakeSecretTool);

        var outcome = new SecretToolBackend("acct", tool.Env()).Store(Key);

        Assert.Equal(StoreOutcome.Stored, outcome);
        Assert.Equal(Key, tool.Stdin);
        Assert.DoesNotContain(Key, tool.Argv, StringComparison.Ordinal);
        Assert.Contains($"store\n--label\n{KeychainIdentity.Label}\nservice\n{KeychainIdentity.Service}\naccount\nacct\n", tool.Argv, StringComparison.Ordinal);
    }

    [Fact]
    public void Store_SecretToolExitsNonZero_ReturnsUnreachable()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake tool is a shell script");
        using var tool = new FakeTool("secret-tool", FakeSecretTool);

        Assert.Equal(StoreOutcome.Unreachable, new SecretToolBackend("acct", tool.Env("fail")).Store(Key));
    }

    [Fact]
    public void Remove_SecretTool_ClearsTheServiceAndAccount()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake tool is a shell script");
        using var tool = new FakeTool("secret-tool", FakeSecretTool);

        Assert.Equal(RemoveOutcome.Removed, new SecretToolBackend("acct", tool.Env()).Remove());
        Assert.Equal(new[] { "clear", "service", KeychainIdentity.Service, "account", "acct" }, tool.Argv.Split('\n', StringSplitOptions.RemoveEmptyEntries));
    }

    [Fact]
    public void Lookup_SecretToolMissingFromPath_ReturnsUnreachable()
    {
        using var empty = new FakeTool("unrelated", "#!/bin/sh\nexit 0\n");

        Assert.Equal(KeychainStatus.Unreachable, new SecretToolBackend("acct", empty.Env()).Lookup().Status);
    }
}

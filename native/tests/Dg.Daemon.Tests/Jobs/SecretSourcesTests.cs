using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

[System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
public sealed class SecretSourcesTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-secret-source-").FullName;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private string Bin => Path.Combine(_root, "bin");

    private string ArgvDump => Path.Combine(_root, "argv.txt");

    private void Aws(string script)
    {
        Directory.CreateDirectory(Bin);
        var path = Path.Combine(Bin, "aws");
        File.WriteAllText(path, "#!/bin/sh\n" + script + "\n");
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }

    private Task<SecretFetchResult> Fetch(SecretSource source, string? path = null, TimeSpan? timeout = null) =>
        SecretSources.FetchAsync(
            source,
            new Dictionary<string, string> { ["PATH"] = path ?? Bin },
            _root,
            timeout ?? TimeSpan.FromSeconds(20),
            TestContext.Current.CancellationToken
        );

    private static SecretSource Source(string? key = null, string? profile = null, string id = "prod/db") =>
        new() { SecretId = id, Region = "eu-west-1", Key = key, Profile = profile };

    [Fact]
    public async Task FetchAsync_RunsTheFixedAwsArgvByFullPathWithAndWithoutAProfile()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Aws($"printf '%s\\n' \"$@\" > '{ArgvDump}'; printf secret-text");

        var plain = await Fetch(Source());
        var plainArgv = File.ReadAllLines(ArgvDump);
        await Fetch(Source(profile: "work"));
        var profiled = File.ReadAllLines(ArgvDump);

        Assert.True(plain.Ok);
        Assert.Equal(["secretsmanager", "get-secret-value", "--secret-id", "prod/db", "--region", "eu-west-1", "--query", "SecretString", "--output", "text"], plainArgv);
        Assert.Equal(["secretsmanager", "get-secret-value", "--secret-id", "prod/db", "--region", "eu-west-1", "--profile", "work", "--query", "SecretString", "--output", "text"], profiled);
    }

    [Fact]
    public async Task FetchAsync_NoKey_KeepsTheTextAndRemovesOnlyTheLastNewline()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Aws("printf 'line one\\nline two\\n\\n'");

        var result = await Fetch(Source());

        Assert.Equal("line one\nline two\n", result.Value!.Reveal());
    }

    [Fact]
    public async Task FetchAsync_Key_TakesTheOwnStringProperty()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Aws("""printf '{"K":"the-value","N":5}\n'""");

        Assert.Equal("the-value", (await Fetch(Source(key: "K"))).Value!.Reveal());
        Assert.Equal(SecretFetchKind.NoKey, (await Fetch(Source(key: "N"))).Kind);
        Assert.Equal(SecretFetchKind.NoKey, (await Fetch(Source(key: "toString"))).Kind);
    }

    [Theory]
    [InlineData("printf None", null, SecretFetchKind.NoText)]
    [InlineData("printf ''", null, SecretFetchKind.NoText)]
    [InlineData("printf None", "K", SecretFetchKind.NoText)]
    [InlineData("printf 'not json at all'", "K", SecretFetchKind.InvalidJson)]
    [InlineData("""printf '{"K":""}'""", "K", SecretFetchKind.NoText)]
    public async Task FetchAsync_BadOutput_GivesTheBunKind(string script, string? key, SecretFetchKind expected)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Aws(script);

        var result = await Fetch(Source(key: key));

        Assert.False(result.Ok);
        Assert.Equal(expected, result.Kind);
        Assert.Null(result.Value);
    }

    [Fact]
    public async Task FetchAsync_NonZeroExit_GivesFailedWithTheFirstStderrLineAndNoStdout()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Aws("printf 'secret-on-stdout'; printf '\\nAccessDenied: no rights\\nsecond line\\n' >&2; exit 254");

        var result = await Fetch(Source());

        Assert.Equal(SecretFetchKind.Failed, result.Kind);
        Assert.Equal("AccessDenied: no rights", result.Detail);
        Assert.DoesNotContain("secret-on-stdout", result.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task FetchAsync_NonZeroExitWithEmptyStderr_FallsBackToTheExitCode()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Aws("exit 7");

        Assert.Equal("exit 7", (await Fetch(Source())).Detail);
    }

    [Fact]
    public async Task FetchAsync_AwsFoundOnlyThroughARelativePathEntry_IsNotInstalled()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var relative = Path.Combine(_root, "relbin");
        Directory.CreateDirectory(relative);
        var planted = Path.Combine(relative, "aws");
        File.WriteAllText(planted, "#!/bin/sh\nprintf planted\n");
        File.SetUnixFileMode(planted, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        var relativeToCwd = Path.GetRelativePath(Directory.GetCurrentDirectory(), relative);

        var result = await Fetch(Source(), path: relativeToCwd);

        Assert.Equal(SecretFetchKind.NotInstalled, result.Kind);
    }

    [Theory]
    [InlineData("-evil", "eu-west-1", null, "secretId")]
    [InlineData("ok", "", null, "region")]
    [InlineData("ok", "eu-west-1", "-p", "profile")]
    public async Task FetchAsync_SourceFieldThatIsEmptyOrStartsWithADash_FailsBeforeAnyProcessStarts(string id, string region, string? profile, string field)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Aws($"echo ran > '{ArgvDump}'");

        var result = await Fetch(new SecretSource { SecretId = id, Region = region, Profile = profile });

        Assert.Equal(SecretFetchKind.Failed, result.Kind);
        Assert.Equal($"the source \"{field}\" is not valid", result.Detail);
        Assert.False(File.Exists(ArgvDump));
    }

    [Fact]
    public async Task FetchAsync_ProgramThatRunsPastTheTimeout_IsKilledAndGivesTheTimeoutKind()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Aws("/bin/sleep 300");

        var result = await Fetch(Source(), timeout: TimeSpan.FromMilliseconds(500));

        Assert.Equal(SecretFetchKind.Timeout, result.Kind);
        Assert.Equal("timed out after 0.5 s", result.Detail);
    }

    [Fact]
    public async Task FetchAsync_StdoutPast128KiB_GivesFailedWithTheSizeText()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Aws("/usr/bin/head -c 140000 /dev/zero | /usr/bin/tr '\\0' 'x'");

        var result = await Fetch(Source());

        Assert.Equal(SecretFetchKind.Failed, result.Kind);
        Assert.Equal("output is larger than 128 KiB", result.Detail);
    }
}

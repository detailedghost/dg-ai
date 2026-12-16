using Dg.Core.Credentials;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class JobLauncherEnvironmentTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-launcher-env-").FullName;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private string GrantsDir => Path.Combine(_root, "grants");

    private string StateRoot => Path.Combine(_root, "jobs");

    private JobLaunchInputs Inputs(Dictionary<string, string?>? daemon = null, Func<string, string?>? credential = null) =>
        new()
        {
            DaemonEnvironment = daemon ?? new Dictionary<string, string?> { ["PATH"] = "/usr/bin", ["HOME"] = "/home/u", ["LANG"] = "C", ["TZ"] = "UTC" },
            DaemonUrl = "http://127.0.0.1:4100",
            GrantsDir = GrantsDir,
            JobStateRoot = StateRoot,
            ReadCredential = credential ?? (_ => null),
        };

    private string EnvFileWith(string text)
    {
        var path = Path.Combine(_root, $"{Guid.NewGuid():N}.env");
        File.WriteAllText(path, text);
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        return path;
    }

    private static IReadOnlyDictionary<string, string> Env(JobEnvironmentResult result)
    {
        Assert.True(result.IsOk, result.Error);
        return result.Variables;
    }

    public static TheoryData<string> LauncherRows => JobFixtures.Names("launcher-env", "launcher-env");

    [Theory]
    [MemberData(nameof(LauncherRows))]
    [System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
    public void BuildEnvironment_FixtureRow_GivesTheBunLauncherKeysValuesWarningsAndErrors(string rowName)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX mode bits");
        var row = JobFixtures.Row("launcher-env", rowName);
        var envFile = row.Has("envFile") ? WriteEnvFile(row.At("envFile")) : "";
        var raw = JobFixtures.Parse(JobFixtures.Compact(row.At("entry")).Replace("$ENVFILE", envFile, StringComparison.Ordinal));
        var parsed = JobConfig.ParseJobEntry("svc", raw, TestStates.Epoch, TimeZoneInfo.Utc);
        var entry = Assert.IsAssignableFrom<AParsedJob>(parsed).Entry;
        var daemon = row.At("daemonEnv").Properties.ToDictionary(pair => pair.Key, pair => (string?)pair.Value.AsString());
        var credentials = row.At("credentials").Properties.ToDictionary(pair => pair.Key, pair => pair.Value.AsString());
        var expect = row.At("expect");

        var result = JobLauncher.BuildEnvironment(entry, Inputs(daemon, name => credentials.GetValueOrDefault(name)));

        Assert.Equal(expect.Flag("ok"), result.IsOk);
        Assert.Equal(expect.List("warnings").Select(warning => warning.AsString()), result.Warnings);
        if (result.IsOk)
        {
            var wanted = expect.At("env").Properties.ToDictionary(pair => pair.Key, pair => pair.Value.AsString().Replace("/fx/grants", GrantsDir, StringComparison.Ordinal).Replace("/fx/jobs", StateRoot, StringComparison.Ordinal));
            Assert.Equal(wanted.OrderBy(pair => pair.Key, StringComparer.Ordinal), result.Variables.OrderBy(pair => pair.Key, StringComparer.Ordinal));
        }
        else
            Assert.Equal(expect.Text("error").Replace("$ENVFILE", envFile, StringComparison.Ordinal), result.Error);
    }

    [System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
    private string WriteEnvFile(JsValue spec)
    {
        var path = EnvFileWith(spec.Text("text"));
        File.SetUnixFileMode(path, (UnixFileMode)spec.Long("mode"));
        return path;
    }

    [Fact]
    public void BuildEnvironment_ReservedGrantPrefixWithBindings_IsRefused()
    {
        var entry = JobEntries.WithCredentialEnv(JobEntries.Continuous(), ("API_KEY", "k")) with { Grant = "pw" };

        var result = JobLauncher.BuildEnvironment(entry, Inputs(credential: _ => "v"));

        Assert.False(result.IsOk);
        Assert.Equal("credential prefix pw is reserved and cannot bind an environment variable", result.Error);
    }

    [Fact]
    public void BuildEnvironment_ResultToString_PrintsNoVariableValue()
    {
        var entry = JobEntries.WithCredentialEnv(JobEntries.Continuous(), ("API_KEY", "api-key"));

        var result = JobLauncher.BuildEnvironment(entry, Inputs(credential: _ => "super-secret-value"));

        Assert.DoesNotContain("super-secret-value", result.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    [System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
    public void GrantTokenFile_Write_CreatesAFileOfModeZeroSixHundredHoldingTheToken()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX mode bits");
        var path = GrantTokenFile.Write(GrantsDir, "github.com", new Secret("grant-token-value"));

        Assert.Equal(Path.Join(GrantsDir, "github.com.token"), path);
        Assert.Equal("grant-token-value", File.ReadAllText(path));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(path));
    }

    [Fact]
    public void GrantTokenFile_StaleFileOfACrashedDaemon_IsReplaced()
    {
        Directory.CreateDirectory(GrantsDir);
        var stale = Path.Join(GrantsDir, "github.com.token");
        File.WriteAllText(stale, "stale-token");

        GrantTokenFile.Write(GrantsDir, "github.com", new Secret("fresh-token"));

        Assert.Equal("fresh-token", File.ReadAllText(stale));
    }
}

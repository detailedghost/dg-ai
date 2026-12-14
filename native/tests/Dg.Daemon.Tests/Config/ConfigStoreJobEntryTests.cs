using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Config;
using Dg.Daemon.Errors;

namespace Dg.Daemon.Tests.Config;

public sealed class ConfigStoreJobEntryTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-config-job-entry-").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private string ConfigPath => Path.Combine(_dir, "d", "config.json");

    private string Seed(string body)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(ConfigPath)!);
        File.WriteAllText(ConfigPath, body);
        return ConfigPath;
    }

    private static JsValue Entry(string json) => JsJson.Parse(Encoding.UTF8.GetBytes(json));

    [Fact]
    public void WriteJobEntry_NewEntry_KeepsOtherKeysAndJobsVersionAndAppendsTheEntry()
    {
        Seed("""{"jobsVersion":2,"native":true,"jobs":{"old":{"x":1}}}""");

        ConfigStore.WriteJobEntry(ConfigPath, "new", Entry("""{"continuous":true,"argv":["a"],"cwd":"/t"}"""));

        Assert.Equal(
            "{\n  \"jobsVersion\": 2,\n  \"native\": true,\n  \"jobs\": {\n    \"old\": {\n      \"x\": 1\n    },\n    \"new\": {\n      \"continuous\": true,\n      \"argv\": [\n        \"a\"\n      ],\n      \"cwd\": \"/t\"\n    }\n  }\n}",
            File.ReadAllText(ConfigPath)
        );
    }

    [Fact]
    public void WriteJobEntry_ExistingName_MovesTheEntryToTheEnd()
    {
        Seed("""{"jobs":{"a":{"k":1},"b":{"k":2}}}""");

        ConfigStore.WriteJobEntry(ConfigPath, "a", Entry("""{"k":3}"""));

        Assert.Equal("{\n  \"jobs\": {\n    \"b\": {\n      \"k\": 2\n    },\n    \"a\": {\n      \"k\": 3\n    }\n  }\n}", File.ReadAllText(ConfigPath));
    }

    [Fact]
    public void WriteJobEntry_NullEntry_RemovesTheName()
    {
        Seed("""{"jobsVersion":2,"jobs":{"old":{"x":1}}}""");

        ConfigStore.WriteJobEntry(ConfigPath, "old", null);

        Assert.Equal("{\n  \"jobsVersion\": 2,\n  \"jobs\": {}\n}", File.ReadAllText(ConfigPath));
    }

    [Fact]
    [System.Runtime.Versioning.SupportedOSPlatform("linux")]
    [System.Runtime.Versioning.SupportedOSPlatform("macos")]
    public void WriteJobEntry_NoFile_CreatesAPrivateDirectoryAndAMode0600File()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX modes");
        ConfigStore.WriteJobEntry(ConfigPath, "a", Entry("{}"));

        Assert.Equal("{\n  \"jobs\": {\n    \"a\": {}\n  }\n}", File.ReadAllText(ConfigPath));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(ConfigPath));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, File.GetUnixFileMode(Path.GetDirectoryName(ConfigPath)!));
    }

    [Fact]
    [System.Runtime.Versioning.SupportedOSPlatform("linux")]
    [System.Runtime.Versioning.SupportedOSPlatform("macos")]
    public void WriteJobEntry_ExistingFileMode_IsPreserved()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX modes");
        Seed("{}");
        File.SetUnixFileMode(ConfigPath, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead);

        ConfigStore.WriteJobEntry(ConfigPath, "a", Entry("{}"));

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead, File.GetUnixFileMode(ConfigPath));
    }

    [Fact]
    public void WriteJobEntry_JobsThatIsNotAnObject_NamesTheFile()
    {
        Seed("""{"jobs":[]}""");

        var failure = Assert.Throws<DaemonCliException>(() => ConfigStore.WriteJobEntry(ConfigPath, "a", Entry("{}")));

        Assert.Equal($"{ConfigPath}: \"jobs\" must be an object", failure.Message);
        Assert.Equal("""{"jobs":[]}""", File.ReadAllText(ConfigPath));
    }

    [Theory]
    [InlineData("[]", "top level must be an object")]
    [InlineData("nope", "not valid JSON")]
    public void WriteJobEntry_ConfigThatIsNotAnObjectOrNotJson_NamesTheFileAndKeepsTheBytes(string body, string reason)
    {
        Seed(body);

        var failure = Assert.Throws<DaemonCliException>(() => ConfigStore.WriteJobEntry(ConfigPath, "a", Entry("{}")));

        Assert.StartsWith($"{ConfigPath}: ", failure.Message);
        Assert.Contains(reason, failure.Message, StringComparison.Ordinal);
        Assert.Equal(body, File.ReadAllText(ConfigPath));
    }

    public static TheoryData<string> FixtureRows => Jobs.JobFixtures.Names("config", "write");

    [Theory]
    [MemberData(nameof(FixtureRows))]
    public void WriteJobEntry_FixtureRow_IsByteEqualToTheBunFile(string rowName)
    {
        var row = Jobs.JobFixtures.Row("config", rowName);
        Seed(row.Text("before"));

        ConfigStore.WriteJobEntry(ConfigPath, row.Text("jobName"), row.Has("entryJson") ? Entry(row.Text("entryJson")) : null);

        Assert.Equal(row.Text("after"), File.ReadAllText(ConfigPath));
    }
}

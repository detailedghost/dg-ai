using System.Collections.Immutable;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class JobSourcesTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-job-sources-").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private SourcePaths Paths => new(Path.Combine(_dir, "jobs"), Path.Combine(_dir, "jobs", "sources.json"));

    private static SourceRecord PathRecord(params string[] jobs) =>
        new PathSourceRecord("/p", [.. jobs], DeclarationHash: null, Credentials: JobFixtures.Parse("{}"), Pin: null, Marks: SourceMarks.None);

    private string Written => File.ReadAllText(Paths.SourcesPath);

    private string ReadError(string text)
    {
        Directory.CreateDirectory(Paths.JobsDir);
        File.WriteAllText(Paths.SourcesPath, text);
        return Assert.Throws<DaemonCliException>(() => JobSources.ReadSourceRecords(Paths)).Message.Replace(Paths.SourcesPath, "@@");
    }

    public static TheoryData<string> CheckRows => JobFixtures.Names("sources", "check");

    [Theory]
    [MemberData(nameof(CheckRows))]
    public void ReadSourceRecords_FixtureRow_GivesTheBunRegistryOrError(string rowName)
    {
        var row = JobFixtures.Row("sources", rowName);
        Directory.CreateDirectory(Paths.JobsDir);
        File.WriteAllText(Paths.SourcesPath, row.Text("fileText"));

        if (row.At("expect").Has("error"))
        {
            var failure = Assert.Throws<DaemonCliException>(() => JobSources.ReadSourceRecords(Paths));
            Assert.Equal(row.At("expect").Text("error"), failure.Message.Replace(Paths.SourcesPath, "@@file@@"));
            return;
        }
        Assert.Equal(JobFixtures.Compact(row.At("expect").At("registry")), SourceProjection.Of(JobSources.ReadSourceRecords(Paths)));
    }

    public static TheoryData<string> WriteRows => JobFixtures.Names("sources", "write");

    [Theory]
    [MemberData(nameof(WriteRows))]
    public void WriteSourceAndUpdateMarks_FixtureRow_AreByteEqualToTheBunFile(string rowName)
    {
        var row = JobFixtures.Row("sources", rowName);
        Directory.CreateDirectory(Paths.JobsDir);
        File.WriteAllText(Paths.SourcesPath, row.Text("before"));

        foreach (var step in row.List("steps"))
        {
            var source = step.TextOrNull("source");
            switch (step.Text("kind"))
            {
                case "mark":
                    JobSources.UpdateMarks(Paths, step.Text("job"), step.Flag("prefixAccepted"), step.TextOrNull("setupDone"));
                    break;
                case "remove":
                    JobSources.WriteSource(Paths, source!, null);
                    break;
                default:
                    JobSources.WriteSource(Paths, source!, JobSources.ReadSourceRecords(Paths)[source!]);
                    break;
            }
        }

        Assert.Equal(row.Text("after"), Written);
    }

    [Fact]
    public void ReadSourceRecords_AbsentFile_IsEmpty()
    {
        Assert.Empty(JobSources.ReadSourceRecords(Paths));
    }

    [Fact]
    public void ReadSourceRecords_NotJson_NamesTheFileAndTheParseError()
    {
        Assert.StartsWith("@@ is not valid JSON: ", ReadError("nope"));
    }

    [Fact]
    public void ReadSourceRecords_NotAnObject_GivesTheBunText()
    {
        Assert.Equal("@@ must be a JSON object keyed by source name", ReadError("[]"));
    }

    [Fact]
    public void ReadSourceRecords_BadSourceName_GivesTheBunText()
    {
        Assert.Equal("@@: source \"Bad Name\" is not a valid source name", ReadError("""{"Bad Name":{"kind":"command"}}"""));
    }

    [Theory]
    [InlineData("""{"s":5}""", "is not an object")]
    [InlineData("""{"s":{"kind":"zip"}}""", "has a \"kind\" that is not \"git\", \"path\" or \"command\"")]
    [InlineData("""{"s":{"kind":"command","x":1}}""", "has the unknown key \"x\"")]
    [InlineData("""{"s":{"kind":"command","prefixAccepted":1}}""", "has a \"prefixAccepted\" that is not a boolean")]
    [InlineData("""{"s":{"kind":"path","path":"rel","jobs":[],"credentials":{}}}""", "has a \"path\" that is not an absolute path")]
    [InlineData("""{"s":{"kind":"path","path":"/p","jobs":["Bad"],"credentials":{}}}""", "has \"jobs\" that is not an array of job names")]
    [InlineData("""{"s":{"kind":"path","path":"/p","jobs":[],"credentials":{},"declarationHash":"zz"}}""", "has a \"declarationHash\" that is not 64 hexadecimal characters")]
    [InlineData("""{"s":{"kind":"path","path":"/p","jobs":[],"credentials":{},"pin":{"kind":"md5","value":"aa"}}}""", "has a \"pin\" that is not a sha256 or commit pin")]
    [InlineData("""{"s":{"kind":"git","url":"-x","ref":null,"sha":"a","jobs":[],"declarationHash":"h","credentials":{}}}""", "has a \"url\" that is not a string or starts with \"-\"")]
    public void ReadSourceRecords_InvalidRecord_NamesTheSourceAndTheProblem(string text, string why)
    {
        Assert.Equal($"the record of \"s\" in @@ is not valid: it {why}", ReadError(text));
    }

    [Fact]
    public void WriteSource_NewRecord_IsByteEqualToTheBunFile()
    {
        JobSources.WriteSource(Paths, "src-a", PathRecord("j1"));
        JobSources.WriteSource(Paths, "cmd", new CommandSourceRecord(SourceMarks.None));

        Assert.Equal(
            "{\n  \"src-a\": {\n    \"kind\": \"path\",\n    \"path\": \"/p\",\n    \"jobs\": [\n      \"j1\"\n    ],\n    \"credentials\": {}\n  },\n  \"cmd\": {\n    \"kind\": \"command\"\n  }\n}\n",
            Written
        );
    }

    [Fact]
    public void WriteSource_NullRecord_RemovesOnlyThatSource()
    {
        JobSources.WriteSource(Paths, "src-a", PathRecord("j1"));
        JobSources.WriteSource(Paths, "cmd", new CommandSourceRecord(SourceMarks.None));

        JobSources.WriteSource(Paths, "src-a", null);

        Assert.Equal("{\n  \"cmd\": {\n    \"kind\": \"command\"\n  }\n}\n", Written);
    }

    [Fact]
    [System.Runtime.Versioning.SupportedOSPlatform("linux")]
    [System.Runtime.Versioning.SupportedOSPlatform("macos")]
    public void WriteSource_Files_AreMode0600InAPrivateDirectory()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX modes");
        JobSources.WriteSource(Paths, "cmd", new CommandSourceRecord(SourceMarks.None));

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(Paths.SourcesPath));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, File.GetUnixFileMode(Paths.JobsDir));
    }

    [Fact]
    public void UpdateMarks_AcceptAndFinish_AreByteEqualToTheBunFile()
    {
        JobSources.WriteSource(Paths, "src-a", PathRecord("j1"));
        JobSources.WriteSource(Paths, "cmd", new CommandSourceRecord(SourceMarks.None));

        JobSources.UpdateMarks(Paths, "j1", prefixAccepted: true, setupDone: "j1");
        JobSources.UpdateMarks(Paths, "other", prefixAccepted: false, setupDone: "other");

        Assert.Equal(
            "{\n  \"cmd\": {\n    \"kind\": \"command\"\n  },\n  \"src-a\": {\n    \"kind\": \"path\",\n    \"path\": \"/p\",\n    \"jobs\": [\n      \"j1\"\n    ],\n    \"credentials\": {},\n    \"prefixAccepted\": true,\n    \"setupDone\": [\n      \"j1\"\n    ]\n  },\n  \"other\": {\n    \"kind\": \"command\",\n    \"setupDone\": [\n      \"other\"\n    ]\n  }\n}\n",
            Written
        );
    }

    [Fact]
    public void UpdateMarks_MarkAlreadySet_LeavesTheFileUntouched()
    {
        JobSources.WriteSource(Paths, "src-a", PathRecord("j1"));
        JobSources.UpdateMarks(Paths, "j1", prefixAccepted: true, setupDone: "j1");
        var before = File.GetLastWriteTimeUtc(Paths.SourcesPath);
        var text = Written;

        JobSources.UpdateMarks(Paths, "j1", prefixAccepted: true, setupDone: "j1");

        Assert.Equal(text, Written);
        Assert.Equal(before, File.GetLastWriteTimeUtc(Paths.SourcesPath));
    }

    [Fact]
    public void FindRecordByJob_And_FindMarkRecord_FollowTheBunLookups()
    {
        var registry = ImmutableDictionary<string, SourceRecord>.Empty.Add("src-a", PathRecord("j1")).Add("solo", new CommandSourceRecord(SourceMarks.None));

        Assert.Equal("src-a", JobSources.FindRecordByJob(registry, "j1")!.Source);
        Assert.Null(JobSources.FindRecordByJob(registry, "solo"));
        Assert.Equal("solo", JobSources.FindMarkRecord(registry, "solo")!.Source);
        Assert.Equal("src-a", JobSources.FindMarkRecord(registry, "j1")!.Source);
        Assert.Null(JobSources.FindMarkRecord(registry, "none"));
    }

    [Fact]
    public void ReadNamedSources_DropsCommandRecords()
    {
        JobSources.WriteSource(Paths, "src-a", PathRecord("j1"));
        JobSources.WriteSource(Paths, "cmd", new CommandSourceRecord(SourceMarks.None));

        Assert.Equal(["src-a"], JobSources.ReadNamedSources(Paths).Keys);
    }

    [Theory]
    [InlineData("""{"kind":"sha256","value":"ab"}""", true)]
    [InlineData("""{"kind":"commit","value":"AB"}""", false)]
    [InlineData("""{"kind":"commit","value":"ab","x":1}""", false)]
    [InlineData("""{"kind":"commit"}""", false)]
    public void CheckPin_AcceptsOnlyTwoKeyLowerHexPins(string pin, bool valid)
    {
        Assert.Equal(valid, JobSources.CheckPin(JobFixtures.Parse(pin)));
    }
}

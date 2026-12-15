using System.Text;
using Dg.Core.Paths;
using Dg.Daemon.Commands.Job;
using Dg.Daemon.Errors;

namespace Dg.Daemon.Tests.Commands.Job;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class SourceRollbackTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-rollback-").FullName;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private static DgPaths PathsOf(string root)
    {
        var env = new Dictionary<string, string?>(StringComparer.Ordinal) { ["HOME"] = root, ["DG_HOME"] = Path.Combine(root, "dg") };
        return DgPaths.Resolve(DgPathSeams.Current(env) with { Cwd = root }).GetOrThrow();
    }

    private string File_(string name) => Path.Combine(_root, name);

    [Fact]
    public void Run_RestoreFileWithOldBytes_WritesTheOldBytesBack()
    {
        var file = File_("config.json");
        File.WriteAllText(file, "new");

        var failures = SourceRollback.Run([new RestoreFile(file, Encoding.UTF8.GetBytes("old"))]);

        Assert.Empty(failures);
        Assert.Equal("old", File.ReadAllText(file));
        if (!OperatingSystem.IsWindows())
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(file));
    }

    [Fact]
    public void Run_RestoreFileWithNoOldBytes_RemovesTheFile()
    {
        var file = File_("sources.json");
        File.WriteAllText(file, "new");

        Assert.Empty(SourceRollback.Run([new RestoreFile(file, null)]));

        Assert.False(File.Exists(file));
    }

    [Fact]
    public void Run_RestoreFileWithNoOldBytesAndNoFile_Passes() =>
        Assert.Empty(SourceRollback.Run([new RestoreFile(File_("never"), null)]));

    [Fact]
    public void Run_RemoveTree_RemovesThePathInsideTheRootAndNoSibling()
    {
        var jobs = Directory.CreateDirectory(File_("jobs")).FullName;
        var clone = Directory.CreateDirectory(Path.Combine(jobs, "src")).FullName;
        File.WriteAllText(Path.Combine(clone, "package.json"), "{}");
        var sibling = Directory.CreateDirectory(Path.Combine(jobs, "other")).FullName;

        Assert.Empty(SourceRollback.Run([new RemoveTree(jobs, clone)]));

        Assert.False(Directory.Exists(clone));
        Assert.True(Directory.Exists(sibling));
    }

    [Fact]
    public void Run_RemoveTreeOutsideItsRoot_FailsAndRemovesNothing()
    {
        var jobs = Directory.CreateDirectory(File_("jobs")).FullName;
        var outside = Directory.CreateDirectory(File_("outside")).FullName;

        var failures = SourceRollback.Run([new RemoveTree(jobs, outside)]);

        Assert.Single(failures);
        Assert.True(Directory.Exists(outside));
    }

    [Fact]
    public void Run_OneRecordFails_StillRunsEveryRecordAfterIt()
    {
        var blocked = Directory.CreateDirectory(File_("blocked")).FullName;
        var good = File_("good.json");
        File.WriteAllText(good, "new");

        var failures = SourceRollback.Run([new RestoreFile(blocked, Encoding.UTF8.GetBytes("x")), new RestoreFile(good, Encoding.UTF8.GetBytes("old"))]);

        Assert.Single(failures);
        Assert.Equal("old", File.ReadAllText(good));
    }

    [Fact]
    public void RollBack_EveryRecordSucceeds_ThrowsTheOriginalError()
    {
        var original = new InvalidOperationException("write failed");
        var paths = PathsOf(_root);

        var thrown = Assert.Throws<InvalidOperationException>(() => SourceRollback.RollBack(original, [new RestoreFile(File_("a"), null)], paths, "src", "; kept"));

        Assert.Same(original, thrown);
    }

    [Fact]
    public void RollBack_ARecordFails_PrintsTheRollbackFailureText()
    {
        var paths = PathsOf(_root);
        var blocked = Directory.CreateDirectory(File_("blocked")).FullName;
        var failures = SourceRollback.Run([new RestoreFile(blocked, Encoding.UTF8.GetBytes("x"))]);

        var thrown = Assert.Throws<DaemonCliException>(() =>
            SourceRollback.RollBack(new InvalidOperationException("write failed"), [new RestoreFile(blocked, Encoding.UTF8.GetBytes("x"))], paths, "src", "; the clone stays at /c")
        );

        Assert.Equal(
            $"write failed; the rollback also failed: {string.Join("; ", failures)} — check {paths.DaemonConfigPath} and {paths.JobSourcesPath}; the clone stays at /c",
            thrown.Message
        );
        Assert.Equal(1, thrown.ExitCode);
    }

    [Fact]
    public void RollBack_TwoRecordsFail_JoinsBothFailuresWithASemicolon()
    {
        var paths = PathsOf(_root);
        var one = Directory.CreateDirectory(File_("one")).FullName;
        var two = Directory.CreateDirectory(File_("two")).FullName;

        var thrown = Assert.Throws<DaemonCliException>(() =>
            SourceRollback.RollBack(
                new InvalidOperationException("boom"),
                [new RestoreFile(one, Encoding.UTF8.GetBytes("x")), new RestoreFile(two, Encoding.UTF8.GetBytes("x"))],
                paths,
                "src",
                ""
            )
        );

        var failures = SourceRollback.Run([new RestoreFile(one, Encoding.UTF8.GetBytes("x")), new RestoreFile(two, Encoding.UTF8.GetBytes("x"))]);
        Assert.Equal(2, failures.Count);
        Assert.Contains($"the rollback also failed: {failures[0]}; {failures[1]} — check", thrown.Message);
        Assert.EndsWith($" — check {paths.DaemonConfigPath} and {paths.JobSourcesPath}", thrown.Message);
    }

    [Fact]
    public void UndoRecords_ToString_PrintsNoFileBytes()
    {
        var text = new RestoreFile(File_("c"), Encoding.UTF8.GetBytes("hunter2-in-config")).ToString();

        Assert.DoesNotContain("hunter2", text);
        Assert.DoesNotContain("104", text);
    }
}

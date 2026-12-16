using System.Diagnostics.CodeAnalysis;
using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Paths;
using Dg.Daemon.Errors;

namespace Dg.Daemon.Commands.Job;

/// <summary>One step of a rollback; SourceRollback.Run carries them out in order.</summary>
public abstract record UndoRecord;

/// <summary>Writes the old bytes of a file back at mode 0600, or removes the file when it had none.</summary>
public sealed record RestoreFile(string Path, byte[]? Bytes) : UndoRecord
{
    public static RestoreFile Snapshot(string path) => new(path, File.Exists(path) ? File.ReadAllBytes(path) : null);

    protected override bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Path = ").Append(Path).Append(", Absent = ").Append(Bytes is null);
        return true;
    }
}

/// <summary>Removes a tree that must lie inside its root.</summary>
public sealed record RemoveTree(string Root, string Path) : UndoRecord;

/// <summary>rollBack and snapshotOf of job-source.ts as data: one function runs the undo list.</summary>
public static class SourceRollback
{
    private const string FailureKey = "dg.rollbackFailed";
    private const UnixFileMode Private = UnixFileMode.UserRead | UnixFileMode.UserWrite;

    public static IReadOnlyList<string> Run(IEnumerable<UndoRecord> records)
    {
        ArgumentNullException.ThrowIfNull(records);
        var failures = new List<string>();
        foreach (var record in records)
        {
            try
            {
                Apply(record);
            }
            catch (Exception failure) when (failure is not OutOfMemoryException)
            {
                failures.Add(ErrorText.Describe(failure));
            }
        }
        return failures;
    }

    [DoesNotReturn]
    public static void RollBack(Exception error, IReadOnlyList<UndoRecord> records, DgPaths paths, string source, string? kept = null)
    {
        ArgumentNullException.ThrowIfNull(error);
        ArgumentNullException.ThrowIfNull(paths);
        var failures = Run(records);
        if (failures.Count == 0)
            throw error;
        var failed = new DaemonCliException($"{ErrorText.Describe(error)}; {FailureText(failures, paths, kept ?? CloneStays(paths, source))}");
        failed.Data[FailureKey] = true;
        throw failed;
    }

    /// <summary>The RollbackFailure text after its leading error.</summary>
    public static string FailureText(IReadOnlyList<string> failures, DgPaths paths, string kept)
    {
        ArgumentNullException.ThrowIfNull(failures);
        ArgumentNullException.ThrowIfNull(paths);
        return $"the rollback also failed: {string.Join("; ", failures)} — check {paths.DaemonConfigPath} and {paths.JobSourcesPath}{kept}";
    }

    public static string CloneStays(DgPaths paths, string source)
    {
        ArgumentNullException.ThrowIfNull(paths);
        return $"; the clone stays at {JobNames.JobSourceDir(paths.JobsDir, source)}";
    }

    public static bool IsRollbackFailure(Exception error) => error is DaemonCliException && error.Data.Contains(FailureKey);

    public static void RemoveInside(string root, string dir)
    {
        ArgumentNullException.ThrowIfNull(root);
        ArgumentNullException.ThrowIfNull(dir);
        var target = System.IO.Path.GetFullPath(dir);
        var parent = System.IO.Path.GetDirectoryName(target);
        if (!JobPaths.InsideRoot(root, target) || parent is null || !RealInside(root, parent))
            throw new InvalidOperationException($"refused to delete {dir}: it is not inside {root}");
        try
        {
            if (Directory.Exists(target) && new DirectoryInfo(target).LinkTarget is null)
                Directory.Delete(target, recursive: true);
            else if (File.Exists(target) || new FileInfo(target).LinkTarget is not null)
                File.Delete(target);
        }
        catch (DirectoryNotFoundException) { }
    }

    private static void Apply(UndoRecord record)
    {
        switch (record)
        {
            case RestoreFile { Bytes: null } restore:
                File.Delete(restore.Path);
                break;
            case RestoreFile restore:
                Write(restore.Path, restore.Bytes!);
                break;
            case RemoveTree remove:
                RemoveInside(remove.Root, remove.Path);
                break;
            default:
                throw new InvalidOperationException("unknown undo record");
        }
    }

    private static void Write(string path, byte[] bytes)
    {
        if (Directory.Exists(path))
            throw new IOException($"EISDIR: illegal operation on a directory, open '{path}'");
        var temp = $"{path}.{Environment.ProcessId}.restore.tmp";
        try
        {
            var options = new FileStreamOptions { Mode = FileMode.Create, Access = FileAccess.Write, Share = FileShare.None };
            if (!OperatingSystem.IsWindows())
                options.UnixCreateMode = Private;
            using (var stream = new FileStream(temp, options))
                stream.Write(bytes);
            if (!OperatingSystem.IsWindows())
                File.SetUnixFileMode(temp, Private);
            File.Move(temp, path, overwrite: true);
        }
        catch
        {
            File.Delete(temp);
            throw;
        }
    }

    private static bool RealInside(string root, string parent)
    {
        var realRoot = RealPath.Resolve(root) ?? System.IO.Path.GetFullPath(root);
        var realParent = RealPath.Resolve(parent) ?? System.IO.Path.GetFullPath(parent);
        return realParent == realRoot || JobPaths.InsideRoot(realRoot, realParent);
    }
}

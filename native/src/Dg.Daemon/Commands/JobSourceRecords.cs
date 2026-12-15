using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Commands;

/// <summary>The read side of the source registry for the job verbs: recordOf, sourceStateOf and removeJobFromSource.</summary>
public static class JobSourceRecords
{
    private const long MaxPackageJsonBytes = 256 * 1024;

    public static SourcePaths PathsOf(JobHost host)
    {
        ArgumentNullException.ThrowIfNull(host);
        return new SourcePaths(host.Paths.JobsDir, host.Paths.JobSourcesPath);
    }

    public static IReadOnlyDictionary<string, SourceRecord> Named(JobHost host)
    {
        ArgumentNullException.ThrowIfNull(host);
        if (!File.Exists(host.Paths.JobSourcesPath))
            return new Dictionary<string, SourceRecord>(StringComparer.Ordinal);
        return JobSupport.Guard(() => JobSources.ReadNamedSources(PathsOf(host)));
    }

    public static SourceMatch? RecordOf(JobHost host, string name) => JobSources.FindRecordByJob(Named(host), name);

    /// <summary>One of ok, changed, missing or invalid.</summary>
    public static string StateOf(JobHost host, string source, PathSourceRecord record)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(record);
        if (!Path.Exists(record.Path))
            return "missing";
        if (record.DeclarationHash is null)
            return "ok";
        try
        {
            return JobDeclarations.DeclarationHash(DeclaredDg(host, source, record.Path)) == record.DeclarationHash ? "ok" : "changed";
        }
        catch (Exception failure) when (failure is not OutOfMemoryException)
        {
            return "invalid";
        }
    }

    private static JsValue DeclaredDg(JobHost host, string source, string dir)
    {
        var dg = PluginManifests.ReadFolderManifest(dir) is { } found ? found.Dg : PackageDg(dir);
        var package = JsRecords.Object([new("dg", dg)]);
        var declaration = JobDeclarations.ParseJobDeclaration(package, new DeclarationContext(source, dir, host.Paths.JobStateRoot), host.Now, host.Zone);
        if (!declaration.IsOk || declaration.Value is not { Jobs.Length: > 0 })
            throw new InvalidOperationException($"{dir} declares no valid jobs");
        return dg;
    }

    private static JsValue PackageDg(string dir)
    {
        if (RegularFileRead.TryRead(Path.Join(dir, "package.json"), MaxPackageJsonBytes, out var bytes) is not FileReadOutcome.Read)
            throw new InvalidOperationException($"{dir} has no readable package.json");
        if (!JsJson.TryParse(bytes, out var package) || !JsRecords.IsRecord(package) || !package!.TryGetProperty("dg", out var dg))
            throw new InvalidOperationException($"{dir} has no \"dg\" block");
        return dg!;
    }

    /// <summary>Takes one job out of its record; the last job removes the record, then the clone.</summary>
    public static void RemoveJob(JobHost host, string job)
    {
        ArgumentNullException.ThrowIfNull(host);
        var paths = PathsOf(host);
        var registry = JobSources.ReadSourceRecords(paths);
        if (JobSources.FindRecordByJob(registry, job) is not { } found)
        {
            if (JobSources.FindMarkRecord(registry, job) is not null)
                JobSources.WriteSource(paths, job, null);
            return;
        }
        var jobs = found.Record switch
        {
            GitSourceRecord git => git.Jobs,
            PathSourceRecord path => path.Jobs,
            _ => [],
        };
        var remaining = jobs.Remove(job);
        if (remaining.Length > 0)
        {
            var marks = found.Record.Marks;
            var kept = marks with { SetupDone = marks.SetupDone?.Remove(job) };
            SourceRecord next = found.Record switch
            {
                GitSourceRecord git => git with { Jobs = remaining, Marks = kept },
                PathSourceRecord path => path with { Jobs = remaining, Marks = kept },
                var other => other,
            };
            JobSources.WriteSource(paths, found.Source, next);
            return;
        }
        JobSources.WriteSource(paths, found.Source, null);
        if (found.Record is GitSourceRecord)
            RemoveInside(paths.JobsDir, JobNames.JobSourceDir(paths.JobsDir, found.Source));
    }

    private static void RemoveInside(string root, string dir)
    {
        var target = Path.GetFullPath(dir);
        var parent = Path.GetDirectoryName(target);
        if (!JobPaths.InsideRoot(root, target) || parent is null || !RealInside(root, parent))
            throw new InvalidOperationException($"refused to delete {dir}: it is not inside {root}");
        if (Directory.Exists(target))
            Directory.Delete(target, recursive: true);
        else if (File.Exists(target))
            File.Delete(target);
    }

    private static bool RealInside(string root, string parent)
    {
        var realRoot = RealPathOf(root);
        var realParent = RealPathOf(parent);
        return realParent == realRoot || JobPaths.InsideRoot(realRoot, realParent);
    }

    private static string RealPathOf(string path)
    {
        var info = new DirectoryInfo(path);
        return info.LinkTarget is not null ? info.ResolveLinkTarget(returnFinalTarget: true)?.FullName ?? info.FullName : info.FullName;
    }
}

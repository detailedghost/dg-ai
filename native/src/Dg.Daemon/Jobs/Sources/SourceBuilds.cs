using System.Collections.Immutable;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Paths;

namespace Dg.Daemon.Jobs;

/// <summary>A job whose first argv word is a path inside the clone or folder.</summary>
public sealed record InCloneJob(string Name, string Path);

/// <summary>The jobs with argv[0] resolved, and the jobs whose argv[0] must stay inside the clone.</summary>
public sealed record Resolved(ImmutableArray<DeclaredJob> Jobs, ImmutableArray<InCloneJob> InClone);

/// <summary>resolveJobs, resolveBuild, insideClone and hasSeparator of job-source.ts, with the platform given.</summary>
public static class SourceBuilds
{
    public static bool HasSeparator(string name, string platform)
    {
        ArgumentNullException.ThrowIfNull(name);
        return name.Contains('/', StringComparison.Ordinal) || (platform == "win32" && name.Contains('\\', StringComparison.Ordinal));
    }

    public static bool IsExecutable(string path, string platform)
    {
        ArgumentNullException.ThrowIfNull(path);
        return platform != "win32" && !OperatingSystem.IsWindows() && Credentials.PosixAccess.IsExecutable(path);
    }

    public static Resolved ResolveJobs(Func<string, string> resolveExecutable, string cloneDir, ImmutableArray<DeclaredJob> jobs, string platform)
    {
        ArgumentNullException.ThrowIfNull(resolveExecutable);
        var inClone = ImmutableArray.CreateBuilder<InCloneJob>();
        var resolved = ImmutableArray.CreateBuilder<DeclaredJob>(jobs.Length);
        foreach (var (name, entry) in jobs)
        {
            var argv = SourceRequest.Strings(entry, "argv").ToArray();
            string first;
            if (!HasSeparator(argv[0], platform))
            {
                first = resolveExecutable(argv[0]);
            }
            else
            {
                first = Path.GetFullPath(argv[0], cloneDir);
                inClone.Add(new InCloneJob(name, first));
            }
            resolved.Add(new DeclaredJob(name, With(entry, "argv", JsRecords.Strings([first, .. argv[1..]]))));
        }
        return new Resolved(resolved.ToImmutable(), inClone.ToImmutable());
    }

    public static ImmutableArray<string> ResolveBuild(
        Func<string, string> resolveExecutable,
        string cloneDir,
        IReadOnlyList<string> build,
        string prefix,
        string platform,
        bool verifyFile = true
    )
    {
        ArgumentNullException.ThrowIfNull(resolveExecutable);
        ArgumentNullException.ThrowIfNull(build);
        if (!HasSeparator(build[0], platform))
            return [resolveExecutable(build[0]), .. build.Skip(1)];
        var path = Path.GetFullPath(build[0], cloneDir);
        const string outside = "\"build\" must stay inside the repository";
        if (!JobPaths.InsideRoot(cloneDir, path))
            throw SourceUrls.Stop(outside, prefix);
        if (verifyFile)
            InsideClone(cloneDir, path, outside, prefix, platform);
        return [path, .. build.Skip(1)];
    }

    public static void InsideClone(string cloneDir, string path, string outside, string prefix, string platform)
    {
        var real = RealPath.Resolve(path);
        if (real is null || !Path.Exists(real))
            throw SourceUrls.Stop($"executable not found: {path}", prefix);
        if (!JobPaths.InsideRoot(RealPath.Resolve(cloneDir) ?? cloneDir, real))
            throw SourceUrls.Stop(outside, prefix);
        if (!File.Exists(real))
            throw SourceUrls.Stop($"executable not found: {path}", prefix);
        if (platform != "win32" && !IsExecutable(real, platform))
            throw SourceUrls.Stop($"file is not executable: {path}", prefix);
    }

    /// <summary>The entry with one key replaced in place, as a JS spread with an override keeps the key order.</summary>
    public static JsValue With(JsValue entry, string key, JsValue value)
    {
        ArgumentNullException.ThrowIfNull(entry);
        var properties = new List<KeyValuePair<string, JsValue>>(entry.Properties.Count + 1);
        var replaced = false;
        foreach (var (name, old) in entry.Properties)
        {
            if (name == key)
            {
                properties.Add(new(name, value));
                replaced = true;
            }
            else
            {
                properties.Add(new(name, old));
            }
        }
        if (!replaced)
            properties.Add(new(key, value));
        return JsRecords.Object(properties);
    }
}

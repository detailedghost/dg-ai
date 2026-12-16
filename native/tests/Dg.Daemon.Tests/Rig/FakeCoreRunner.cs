using Dg.Core.Abstractions;
using Dg.Core.Files;
using Dg.Core.Paths;
using Dg.Daemon.Gate;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Rig;

internal sealed class FakeCoreRunner(Func<string[], int> behavior) : ICoreRunner
{
    private readonly List<string[]> _calls = [];

    public IReadOnlyList<string[]> Calls
    {
        get
        {
            lock (_calls)
                return [.. _calls];
        }
    }

    public int Run(string[] argv)
    {
        lock (_calls)
            _calls.Add(argv);
        return behavior(argv);
    }

    public static FakeCoreRunner Stamping(IReadOnlyDictionary<string, string?> env, int exit = 0) =>
        new(_ =>
        {
            TestStamp.WriteCurrent(PathsOf(env));
            return exit;
        });

    public static FakeCoreRunner Exiting(int exit) => new(_ => exit);

    public static DgPaths PathsOf(IReadOnlyDictionary<string, string?> env) =>
        DgPaths.Resolve(DgPathSeams.Current(env)).GetOrThrow();
}

internal static class TestStamp
{
    public static void Write(DgPaths paths, string version, int schema)
    {
        PrivateFile.EnsureDirectory(paths.DaemonDir);
        PrivateFile.WriteAtomic(
            PrestartStamp.PathFor(paths),
            System.Text.Encoding.UTF8.GetBytes($"{{\"version\":\"{version}\",\"schema\":{schema}}}")
        );
    }

    public static void WriteCurrent(DgPaths paths) => Write(paths, DaemonBuild.PackageVersion, DaemonDb.SchemaVersion);
}

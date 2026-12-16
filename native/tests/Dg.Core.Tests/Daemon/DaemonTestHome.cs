using Dg.Core.Paths;

namespace Dg.Core.Tests.Daemon;

internal sealed class DaemonTestHome : IDisposable
{
    public DaemonTestHome()
    {
        Root = Directory.CreateTempSubdirectory("dg-daemon-core-").FullName;
        Paths = DgPaths
            .Resolve(
                new DgPathSeams(
                    OperatingSystem.IsWindows() ? DgPlatform.Windows : DgPlatform.Linux,
                    Root,
                    Root,
                    new Dictionary<string, string?> { ["DG_HOME"] = Root }
                )
            )
            .Value!;
    }

    public string Root { get; }

    public DgPaths Paths { get; }

    public void Dispose() => Directory.Delete(Root, recursive: true);
}

[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class SharedSecretRegistryCollection
{
    public const string Name = "shared default secret registry";
}

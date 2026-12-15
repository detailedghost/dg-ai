namespace Dg.Daemon.Tests.Rig;

[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class WorkingDirectoryCollection
{
    public const string Name = "process working directory";
}

namespace Dg.Daemon.Tests;

[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class SharedSecretRegistryCollection
{
    public const string Name = "shared default secret registry";
}

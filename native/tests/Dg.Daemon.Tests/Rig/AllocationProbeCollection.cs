namespace Dg.Daemon.Tests.Rig;

/// <summary>Tests that read GC.GetTotalAllocatedBytes, a process-wide counter, so no other class may run beside them.</summary>
[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class AllocationProbeCollection
{
    public const string Name = "allocation probe";
}

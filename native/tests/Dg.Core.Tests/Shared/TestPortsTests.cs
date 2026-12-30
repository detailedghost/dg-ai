using System.Collections.Concurrent;
using System.Net;

namespace Dg.Core.Tests.Shared;

public sealed class TestPortsTests
{
    [Fact]
    public void Free_ParallelCallers_GetDistinctPortsInsideTheHeldBlock()
    {
        var ports = new ConcurrentBag<int>();

        Parallel.For(0, 200, _ => ports.Add(TestPorts.Free()));

        Assert.Equal(200, ports.Distinct().Count());
        Assert.All(ports, static port => Assert.InRange(port, TestPorts.BlockStart + 1, TestPorts.BlockStart + TestPorts.BlockSize - 1));
    }

    [Fact]
    public void ClaimBlock_WhenABlockIsHeld_TakesAnotherBlock()
    {
        var held = TestPorts.BlockStart;

        using var other = TestPorts.ClaimBlock();

        Assert.NotEqual(held, ((IPEndPoint)other.LocalEndpoint).Port);
    }
}

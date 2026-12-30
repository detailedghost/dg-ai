namespace Dg.Core.Tests.Leaks;

[Collection(LeakCollection.Name)]
public sealed class LeakMeterTests
{
    [Fact]
    public async Task MeasureAsync_Batches_ReportsEveryBatchWithGcAndAllocationData()
    {
        var report = await LeakMeter.MeasureAsync(() => Task.FromResult(new byte[64]), batches: 3, perBatch: 50, warmup: 10);

        Assert.Equal(3, report.Batches.Length);
        Assert.All(report.Batches, batch => Assert.True(batch.HeapBytes > 0, batch.ToString()));
        Assert.All(report.Batches, batch => Assert.True(batch.AllocatedBytesPerCall >= 64, batch.ToString()));
        var described = report.Describe();
        Assert.Equal(3, described.Split('\n').Count(line => line.StartsWith("batch ")));
        Assert.Contains("gc0=", described);
        Assert.Contains("gc1=", described);
        Assert.Contains("gc2=", described);
        Assert.Contains("heapSize=", described);
        Assert.Contains("alloc/call=", described);
    }

    [Fact]
    public async Task MeasureAsync_OneStepInTheLastBatch_IsNotALeakPerCall()
    {
        var kept = new List<byte[]>();
        var calls = 0;

        var report = await LeakMeter.MeasureAsync(
            () =>
            {
                if (++calls == 1_550)
                    kept.Add(new byte[256 * 1024]);
                return Task.CompletedTask;
            },
            batches: 4,
            perBatch: 400,
            warmup: 0
        );

        Assert.True(report.BytesPerIteration < 64, report.Describe());
        GC.KeepAlive(kept);
    }

    [Fact]
    public async Task MeasureAsync_EachCallKeepsMemory_ReportsTheLeak()
    {
        var kept = new List<byte[]>(2_000);

        var report = await LeakMeter.MeasureAsync(
            () =>
            {
                kept.Add(new byte[200]);
                return Task.CompletedTask;
            },
            batches: 4,
            perBatch: 400,
            warmup: 0
        );

        Assert.True(report.BytesPerIteration >= 200, report.Describe());
        GC.KeepAlive(kept);
    }
}

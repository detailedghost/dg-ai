using System.Diagnostics;
using Dg.Spikes.Wayland;

namespace Dg.Spikes.Tests;

public sealed class WaylandTests
{
    [Fact]
    public void Open_AgainstFakeCompositor_SendsTheLayerSurfaceRequests()
    {
        var (fake, fd) = FakeCompositor.Start();
        using var _ = fake;
        using var client = new WaylandClient(new WaylandConnection(fd), static _ => { });
        Assert.Null(client.Init());

        client.Open(new PanelOptions { Close = CloseMethod.Focus });
        client.Pump(1500, () => fake.Requests.Contains("attach"));
        client.Roundtrip();

        var requests = fake.Requests.ToArray();
        Assert.Contains("get_layer_surface", requests);
        Assert.Contains("set_size 340 300", requests);
        Assert.Contains("set_anchor", requests);
        Assert.Contains("set_margin", requests);
        Assert.Contains("commit", requests);
        Assert.Contains("ack_configure 77", requests);
        Assert.True(Array.IndexOf(requests, "ack_configure 77") < Array.IndexOf(requests, "attach"));
    }

    [Fact]
    public void Open_AtScaleOne_PassesOneSharedMemoryDescriptorWithTheFullPool()
    {
        var (fake, fd) = FakeCompositor.Start();
        using var _ = fake;
        using var client = new WaylandClient(new WaylandConnection(fd), static _ => { });
        Assert.Null(client.Init());

        client.Open(new PanelOptions { Close = CloseMethod.Focus });
        client.Pump(1500, () => fake.PoolBytes > 0);

        Assert.Equal(1, fake.PoolFdCount);
        Assert.Equal(340 * 300 * 4, fake.PoolBytes);
    }

    [Fact]
    public void Init_WithoutLayerShellGlobal_ReportsNoLayerShell()
    {
        var (fake, fd) = FakeCompositor.Start(offerLayerShell: false);
        using var _ = fake;
        using var client = new WaylandClient(new WaylandConnection(fd), static _ => { });

        Assert.Equal("no layer shell", client.Init());
    }

    [Fact]
    public void Pump_AfterTheCompositorClosesTheSocket_ThrowsAndDoesNotSpin()
    {
        var (fake, fd) = FakeCompositor.Start();
        using var client = new WaylandClient(new WaylandConnection(fd), static _ => { });
        Assert.Null(client.Init());
        fake.CloseSocket();

        var before = Process.GetCurrentProcess().TotalProcessorTime;
        var ended = false;
        var watch = Stopwatch.StartNew();
        while (watch.Elapsed < TimeSpan.FromSeconds(2))
        {
            try
            {
                client.Pump(100);
            }
            catch (IOException)
            {
                ended = true;
                Thread.Sleep(100);
            }
        }
        var spent = Process.GetCurrentProcess().TotalProcessorTime - before;

        Assert.True(ended);
        Assert.True(spent < TimeSpan.FromMilliseconds(50), $"spent {spent.TotalMilliseconds} ms");
    }

    [Fact]
    public void Pointer_ButtonFromFakeCompositor_IsLoggedOnThePanel()
    {
        var (fake, fd) = FakeCompositor.Start();
        using var _ = fake;
        var log = new List<string>();
        using var client = new WaylandClient(new WaylandConnection(fd), line => log.Add(line));
        Assert.Null(client.Init());

        client.Open(new PanelOptions { Close = CloseMethod.Focus });
        client.Pump(1500, () => log.Any(l => l.StartsWith("pointer button", StringComparison.Ordinal)));

        Assert.Contains(log, l => l.StartsWith("pointer button 272 press", StringComparison.Ordinal));
    }
}

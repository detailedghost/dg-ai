using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;

namespace Dg.Daemon.Tests.Host;

public sealed class LoopbackBindTests(ServeHarness serve) : IClassFixture<ServeHarness>
{
    [Fact]
    public async Task Bind_NonLoopbackIPv4Address_RefusesConnection()
    {
        var address = FirstNonLoopbackIPv4();
        Assert.SkipWhen(address is null, "the machine has no non-loopback IPv4 address");
        using var client = new TcpClient(AddressFamily.InterNetwork);
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));

        var failure = await Assert.ThrowsAnyAsync<SocketException>(async () =>
            await client.ConnectAsync(address!, serve.Port, cts.Token)
        );

        Assert.Equal(SocketError.ConnectionRefused, failure.SocketErrorCode);
    }

    [Fact]
    public async Task Bind_LoopbackAddress_AcceptsConnection()
    {
        using var client = new TcpClient(AddressFamily.InterNetwork);
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));

        await client.ConnectAsync(IPAddress.Loopback, serve.Port, cts.Token);

        Assert.True(client.Connected);
    }

    private static IPAddress? FirstNonLoopbackIPv4()
    {
        foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (nic.OperationalStatus != OperationalStatus.Up || nic.NetworkInterfaceType == NetworkInterfaceType.Loopback)
                continue;
            foreach (var unicast in nic.GetIPProperties().UnicastAddresses)
            {
                if (unicast.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(unicast.Address))
                    return unicast.Address;
            }
        }
        return null;
    }
}

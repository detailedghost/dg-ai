using System.Net;
using System.Net.Sockets;
using Dg.Phone.Direct.Link;
using Dg.Phone.Listener;

namespace Dg.Phone.Tests.Direct.Link;

public sealed class LanNetworkTests
{
    [Theory]
    [InlineData("10.0.0.5")]
    [InlineData("172.16.0.1")]
    [InlineData("172.31.255.1")]
    [InlineData("192.168.1.4")]
    [InlineData("100.64.0.1")]
    [InlineData("100.127.1.1")]
    [InlineData("fd12::1")]
    public void IsLan_LanOrOverlayAddress_IsTrue(string address) =>
        Assert.True(LanAddresses.IsLan(IPAddress.Parse(address)));

    [Theory]
    [InlineData("0.0.0.0")]
    [InlineData("::")]
    [InlineData("127.0.0.1")]
    [InlineData("127.9.9.9")]
    [InlineData("::1")]
    [InlineData("::ffff:127.0.0.1")]
    [InlineData("::ffff:10.0.0.5")]
    [InlineData("169.254.1.1")]
    [InlineData("fe80::1")]
    [InlineData("224.0.0.1")]
    [InlineData("ff02::1")]
    [InlineData("255.255.255.255")]
    [InlineData("172.32.0.1")]
    [InlineData("100.128.0.1")]
    [InlineData("203.0.113.7")]
    [InlineData("2001:db8::1")]
    public async Task Network_AddressThatIsNotLan_IsNeverBoundOrDialed(string text)
    {
        var address = IPAddress.Parse(text);

        Assert.False(LanAddresses.IsLan(address));
        Assert.Empty(LanAddresses.Pick([address]));
        Assert.Throws<ArgumentException>(() => LanNetwork.Instance.Listen(address));
        await Assert.ThrowsAsync<ArgumentException>(async () =>
            await LanNetwork.Instance.ConnectAsync(
                new IPEndPoint(address, 9),
                TestContext.Current.CancellationToken
            )
        );
    }

    [Theory]
    [InlineData("10.0.0.5", "10.0.0.5", true)]
    [InlineData("10.0.0.5", "::ffff:10.0.0.5", true)]
    [InlineData("fd12::1", "fd12::1%3", true)]
    [InlineData("10.0.0.5", "10.0.0.6", false)]
    [InlineData("10.0.0.5", "fd12::1", false)]
    public void IsSame_EachForm_ComparesTheAddressOnly(string left, string right, bool expected) =>
        Assert.Equal(expected, LanAddresses.IsSame(IPAddress.Parse(left), IPAddress.Parse(right)));

    [Fact]
    public void IsOwn_AddressOfTheLoopbackInterface_IsTrue() =>
        Assert.True(LanAddresses.IsOwn(IPAddress.Loopback));

    [Fact]
    public void IsOwn_EachOfferedAddress_IsTrue() =>
        Assert.All(LanAddresses.OfThisMachine(), static address => Assert.True(LanAddresses.IsOwn(address)));

    [Fact]
    public async Task AcceptAsync_FirstSocketIsReset_GivesTheNextSocket()
    {
        Assert.SkipUnless(DirectLinks.IsSupported, "no direct link on Windows");
        var token = TestContext.Current.CancellationToken;
        using var port = SocketPort.Bind(IPAddress.Loopback, IPAddress.Loopback);
        using (var reset = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp))
        {
            await reset.ConnectAsync(port.Endpoint, token);
            reset.LingerState = new LingerOption(true, 0);
        }
        await using var good = await SocketPort.DialAsync(port.Endpoint, token);
        await good.WriteAsync("x"u8.ToArray(), token);

        for (var i = 0; i < 2; i++)
        {
            var (stream, remote) = await port.AcceptAsync(token).AsTask().WaitAsync(TimeSpan.FromSeconds(10), token);
            await using var accepted = stream;
            Assert.True(IPAddress.IsLoopback(remote));
            try
            {
                if (await accepted.ReadAsync(new byte[1], token) == 1)
                    return;
            }
            catch (IOException) { }
        }
        Assert.Fail("the good socket was not accepted");
    }

    [Fact]
    public void Pick_ManyAddresses_KeepsTheFirstEightWithNoDuplicate()
    {
        IPAddress[] many = [.. Enumerable.Range(0, 12).Select(static i => IPAddress.Parse($"10.0.{i / 2}.1"))];
        IPAddress[] wide = [.. Enumerable.Range(0, 12).Select(static i => IPAddress.Parse($"10.1.{i}.1"))];

        Assert.Equal(6, LanAddresses.Pick(many).Count);
        Assert.Equal(wide[..8], LanAddresses.Pick(wide));
    }

    [Fact]
    public void OfThisMachine_RealInterfaces_HoldsLanAddressesOnly() =>
        Assert.All(LanAddresses.OfThisMachine(), static address => Assert.True(LanAddresses.IsLan(address)));

    [Fact]
    public void ListenerOptions_WithNoSeam_UsesTheLanNetworkAndTheSeamIsNotPublic()
    {
        using var rig = new Listener.ListenerRig();

        Assert.Same(LanNetwork.Instance, rig.Options().LinkNetwork);
        Assert.True(typeof(ListenerOptions).GetProperty("LinkNetwork", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!.SetMethod!.IsAssembly);
    }
}

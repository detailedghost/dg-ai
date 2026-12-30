using System.Runtime.Versioning;
using Dg.Phone.Local;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Listener;
using Dg.Phone.Tests.Local;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Send;

[UnsupportedOSPlatform("windows")]
public sealed class ListenerOwnRelaysTests : IDisposable
{
    private readonly ListenerRig _rig = new(relay: "wss://own.example");

    public void Dispose() => _rig.Dispose();

    [Fact]
    public async Task PublishAsync_ContactWithItsOwnCardRelay_SendsOnlyToTheCardAndTheRelaysSetting()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var other = TestKeys.New("other-contact");
        PhoneStore.AddContact(
            _rig.Db,
            new ContactRecord(
                NpubCodec.FromHex(other.Pub),
                "bob",
                ["wss://bob-card.example"],
                "default",
                ListenerRig.Start,
                "accept",
                null,
                null,
                null
            )
        );
        _rig.Start_();
        await _rig.WaitUntilAsync(() => _rig.Pool.Queried.Count >= 2);
        var socket = LocalEndpoint.SocketPath(_rig.Paths.PhoneRoot);
        await _rig.WaitUntilAsync(() => File.Exists(socket));
        await using var client = await LiveClient.ConnectAsync(_rig.Paths.PhoneRoot, TestContext.Current.CancellationToken);
        var recipient = TestKeys.New("far-recipient");
        var wrap = TestKeys.Wrap(recipient, "hello", 1_800_000_000);

        var reply = await client.PublishAsync(
            wrap,
            NpubCodec.FromHex(recipient.Pub),
            ["wss://far-card.example"],
            LocalProtocol.Full,
            10_000,
            TestContext.Current.CancellationToken
        );

        Assert.True(reply!.Ok);
        Assert.Equal(["wss://far-card.example", "wss://own.example"], reply.Results!.Select(r => r.Relay));
    }
}

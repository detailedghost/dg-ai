using Dg.Phone.Nostr;

namespace Dg.Phone.Tests.Relay;

public sealed class FakePoolTests
{
    private const int Publishers = 16;
    private const int PerPublisher = 2_000;
    private const string Relay = "wss://relay.example";

    [Fact]
    public async Task PublishAsync_ConcurrentPublishers_RecordsEveryEvent()
    {
        var pool = new FakePool();
        using var gate = new Barrier(Publishers);
        var tasks = Enumerable
            .Range(0, Publishers)
            .Select(publisher =>
                Task.Factory.StartNew(
                    async () =>
                    {
                        gate.SignalAndWait();
                        for (var i = 0; i < PerPublisher; i++)
                            await pool.PublishAsync(
                                [Relay],
                                Event(publisher, i),
                                TimeSpan.Zero,
                                CancellationToken.None
                            );
                    },
                    CancellationToken.None,
                    TaskCreationOptions.LongRunning,
                    TaskScheduler.Default
                ).Unwrap()
            );

        await Task.WhenAll(tasks);

        Assert.Equal(Publishers * PerPublisher, pool.Events.Count);
        Assert.Equal(Publishers * PerPublisher, pool.Published.Count);
        Assert.Equal(Publishers * PerPublisher, pool.Events.Select(static e => e.Id).Distinct().Count());
    }

    private static NostrEvent Event(int publisher, int index) =>
        new()
        {
            Id = $"{publisher:x2}{index:x62}",
            Pubkey = new string('b', 64),
            CreatedAt = 1,
            Kind = 1059,
            Tags = [],
            Content = "",
            Sig = new string('d', 128),
        };
}

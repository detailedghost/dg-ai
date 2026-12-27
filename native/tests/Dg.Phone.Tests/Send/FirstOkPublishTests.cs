using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Send;

public sealed class FirstOkPublishTests
{
    private static readonly NostrEvent Event = new()
    {
        Id = new string('e', 64),
        Pubkey = new string('0', 64),
        CreatedAt = 1,
        Kind = 1059,
        Tags = [],
        Content = "",
        Sig = new string('0', 128),
    };

    public static TheoryData<int> Rows => SendFixtures.Indexes(SendFixtures.Publish, "rows");

    [Fact]
    public void FirstOkGraceMs_IsSevenHundredFiftyMilliseconds() =>
        Assert.Equal(750, RelayPublisher.FirstOkGraceMs);

    [Theory]
    [MemberData(nameof(Rows))]
    public async Task PublishAsync_FixtureCase_GivesTheBunReport(int index)
    {
        var row = SendFixtures.At(SendFixtures.Publish, index, "rows");
        var time = new ManualTime();
        var pool = new ScriptedPool(time);
        foreach (var plan in row.GetProperty("behavior").EnumerateObject())
        {
            pool.Plans[plan.Name] = new RelayPlan(
                plan.Value.GetProperty("at").GetInt64(),
                plan.Value.GetProperty("result").GetString()!
            );
        }
        foreach (var found in row.GetProperty("found").EnumerateArray())
            pool.HasEvent.Add(found.GetString()!);
        var relays = SendFixtures.Strings(row.GetProperty("relays"));
        var options = new PublishOptions
        {
            ConfirmMs = row.GetProperty("confirmMs").GetInt64(),
            ReqTimeoutMs = row.GetProperty("reqMs").GetInt64(),
            FirstOkGraceMs = row.GetProperty("graceMs").ValueKind == System.Text.Json.JsonValueKind.Number
                ? row.GetProperty("graceMs").GetInt64()
                : null,
            FirstOkFrom = row.GetProperty("firstOkFrom").ValueKind == System.Text.Json.JsonValueKind.Array
                ? SendFixtures.Strings(row.GetProperty("firstOkFrom"))
                : null,
        };

        var publishing = RelayPublisher
            .PublishAsync(pool, relays, Event, options, time, TestContext.Current.CancellationToken)
            .AsTask();
        await StepAsync(time, pool, relays.Count, publishing);
        var report = await publishing;

        var expected = row.GetProperty("report");
        Assert.Equal(
            expected.GetProperty("results").EnumerateArray().Select(Result),
            report.Results.Select(r => (r.Relay, r.Status.ToString().ToLowerInvariant(), r.Reason))
        );
        Assert.Equal(SendFixtures.Strings(expected.GetProperty("ok")), report.Ok);
        Assert.Equal(SendFixtures.Strings(expected.GetProperty("unconfirmed")), report.Unconfirmed);
        Assert.Equal(
            expected.GetProperty("failed").EnumerateArray().Select(f => (f.GetProperty("relay").GetString()!, f.GetProperty("reason").GetString()!)),
            report.Failed.Select(f => (f.Relay, f.Reason))
        );
        Assert.Equal(
            SendFixtures.Strings(row.GetProperty("queried")).Order(StringComparer.Ordinal),
            pool.Queries.Select(q => q[0]).Order(StringComparer.Ordinal)
        );
    }

    [Fact]
    public async Task PublishAsync_FirstOkMode_StartsEachRelayBeforeItReturnsToTheCaller()
    {
        var pool = new ScriptedPool(TimeProvider.System);
        string[] relays = [.. Enumerable.Range(0, 10).Select(i => $"wss://r{i}.example")];

        var publishing = RelayPublisher.PublishAsync(
            pool,
            relays,
            Event,
            new PublishOptions { FirstOkGraceMs = RelayPublisher.FirstOkGraceMs },
            TimeProvider.System,
            TestContext.Current.CancellationToken
        );
        var started = pool.Published.Select(p => p.Relay).ToArray();
        await publishing;

        Assert.Equal(relays, started);
    }

    private static (string, string, string) Result(System.Text.Json.JsonElement item) =>
        (
            item.GetProperty("relay").GetString()!,
            item.GetProperty("status").GetString()!,
            item.TryGetProperty("reason", out var reason) ? reason.GetString()! : ""
        );

    private static async Task StepAsync(ManualTime time, ScriptedPool pool, int relays, Task task)
    {
        for (var wait = 0; wait < 2000 && pool.Started < relays; wait++)
            await Task.Delay(1, TestContext.Current.CancellationToken);
        for (var step = 0; step < 2000 && !task.IsCompleted; step++)
        {
            time.Advance(TimeSpan.FromMilliseconds(5));
            await Task.Delay(2, TestContext.Current.CancellationToken);
        }
        await task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
    }
}

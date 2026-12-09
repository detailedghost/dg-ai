using Dg.Phone.Hook;

namespace Dg.Phone.Tests.Hook;

public sealed class HookRunnerTests
{
    private const long Now = HookRig.Now;

    [Fact]
    public async Task NotifyAsync_UnreadRows_DeliversOldestFirstAndMarksEachRead()
    {
        using var rig = new HookRig(contact: true);
        rig.Add("b", Now + 1);
        rig.Add("a", Now);

        await rig.Runner.NotifyAsync();

        Assert.Empty(rig.Unread());
        Assert.Equal(["a", "b"], rig.Command.Ids());
        Assert.Equal(
            $$"""{"id":"a","ts":{{Now}},"from":"npub1them","handle":"+velora","text":"text of a"}""",
            rig.Command.Payloads[0]
        );
    }

    [Fact]
    public async Task NotifyAsync_OldestRowFails_BlocksNewerRowsUntilItSucceeds()
    {
        using var rig = new HookRig();
        rig.Add("a", Now);
        rig.Add("b", Now + 1);
        rig.Command.Outcome = static call => call > 1;

        await rig.Runner.NotifyAsync();

        Assert.Equal([TimeSpan.FromSeconds(5)], rig.Time.Pending());
        Assert.Equal(["a"], rig.Command.Ids());
        Assert.Equal(["a", "b"], rig.Unread());

        rig.Time.Advance(TimeSpan.FromSeconds(5));
        await rig.Runner.SettleAsync();

        Assert.Empty(rig.Unread());
        Assert.Equal(["a", "a", "b"], rig.Command.Ids());
    }

    [Fact]
    public async Task NotifyAsync_FailsTwice_BacksOffFiveThenThirtySeconds()
    {
        using var rig = new HookRig();
        rig.Add("a", Now);
        rig.Command.Outcome = static call => call > 2;

        await rig.Runner.NotifyAsync();
        Assert.Equal([TimeSpan.FromSeconds(5)], rig.Time.Pending());

        rig.Time.Advance(TimeSpan.FromSeconds(5));
        await rig.Runner.SettleAsync();
        Assert.Equal([TimeSpan.FromSeconds(30)], rig.Time.Pending());

        rig.Time.Advance(TimeSpan.FromSeconds(30));
        await rig.Runner.SettleAsync();

        Assert.Empty(rig.Unread());
        Assert.Equal(2, rig.Attempts("a"));
    }

    [Fact]
    public async Task NotifyAsync_AlwaysFails_UsesEveryBackoffStepThenStopsAtFiveAttempts()
    {
        using var rig = new HookRig();
        rig.Add("a", Now);
        rig.Command.Outcome = static _ => false;
        List<TimeSpan> armed = [];

        await rig.Runner.NotifyAsync();
        while (rig.Time.Pending() is [var next])
        {
            armed.Add(next);
            rig.Time.Advance(next);
            await rig.Runner.SettleAsync();
        }

        Assert.Equal(
            [
                TimeSpan.FromSeconds(5),
                TimeSpan.FromSeconds(30),
                TimeSpan.FromSeconds(120),
                TimeSpan.FromSeconds(300),
            ],
            armed
        );
        Assert.Equal(OnMessageRetry.MaxAttempts, rig.Attempts("a"));
        Assert.Equal(OnMessageRetry.MaxAttempts, rig.Command.Calls);
        Assert.Equal(["a"], rig.Unread());
    }

    [Fact]
    public async Task NotifyAsync_RowAtAttemptCap_IsSkippedAndNewerRowsStillFlow()
    {
        using var rig = new HookRig();
        rig.Add("m1", Now);
        rig.Add("m2", Now + 1, "npub1other");
        for (var i = 0; i < OnMessageRetry.MaxAttempts; i++)
            rig.Db.BumpAttempts("m1");

        await rig.Runner.NotifyAsync();

        Assert.Equal(["m2"], rig.Command.Ids());
        Assert.Equal(["m1"], rig.Unread());
        Assert.Equal(OnMessageRetry.MaxAttempts, rig.Attempts("m1"));
    }

    [Fact]
    public async Task Stop_WhileFirstAttemptRuns_ArmsNoRetryWhenItFails()
    {
        using var rig = new HookRig();
        rig.Add("a", Now);
        rig.Command.Outcome = static _ => false;
        rig.Command.Hold = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        var notified = rig.Runner.NotifyAsync();
        rig.Runner.Stop();
        rig.Command.Hold.SetResult();
        await notified;
        await rig.Runner.SettleAsync();

        Assert.Empty(rig.Time.Pending());
        Assert.Equal(1, rig.Attempts("a"));
        Assert.Equal(["a"], rig.Unread());
    }

    [Fact]
    public async Task SettleAsync_AfterCoalescedNotifyAndStop_WaitsForTheDeliveryInFlight()
    {
        using var rig = new HookRig();
        rig.Add("a", Now);
        rig.Command.Hold = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        _ = rig.Runner.NotifyAsync();
        _ = rig.Runner.NotifyAsync();
        rig.Runner.Stop();
        var settled = rig.Runner.SettleAsync();

        Assert.False(settled.IsCompleted);
        rig.Command.Hold.SetResult();
        await settled;

        Assert.Empty(rig.Unread());
        Assert.Equal(1, rig.Command.Calls);
    }

    [Fact]
    public async Task NotifyAsync_DuringBackoff_KeepsTheTimerAndDoesNotStackAnother()
    {
        using var rig = new HookRig();
        rig.Add("a", Now);
        rig.Command.Outcome = static _ => false;

        var first = rig.Runner.NotifyAsync();
        var second = rig.Runner.NotifyAsync();
        await first;
        await second;
        Assert.Equal([TimeSpan.FromSeconds(5)], rig.Time.Pending());
        Assert.Equal(1, rig.Attempts("a"));

        rig.Add("b", Now + 1);
        await rig.Runner.NotifyAsync();
        Assert.Equal([TimeSpan.FromSeconds(5)], rig.Time.Pending());
        Assert.Equal(1, rig.Attempts("a"));

        rig.Runner.Stop();
        Assert.Empty(rig.Time.Pending());
        rig.Time.Advance(TimeSpan.FromSeconds(10));
        await rig.Runner.SettleAsync();
        Assert.Equal(1, rig.Attempts("a"));
    }

    [Fact]
    public async Task NotifyAsync_WhileDeliveryInFlight_RunsOneMorePassAndTerminates()
    {
        using var rig = new HookRig();
        rig.Add("a", Now);

        var first = rig.Runner.NotifyAsync();
        var second = rig.Runner.NotifyAsync();
        await first;
        await second;
        await rig.Runner.SettleAsync();

        Assert.Empty(rig.Unread());
        Assert.Equal(1, rig.Command.Calls);
    }

    [Fact]
    public async Task RetryStuckAsync_StuckRow_GetsOneFreshAttempt()
    {
        using var rig = new HookRig();
        rig.Add("m1", Now);
        for (var i = 0; i < OnMessageRetry.MaxAttempts; i++)
            rig.Db.BumpAttempts("m1");

        await rig.Runner.RetryStuckAsync();

        Assert.Empty(rig.Unread());
    }

    [Fact]
    public async Task RetryStuckAsync_StuckRowFails_BumpsAttemptsAndArmsNoTimer()
    {
        using var rig = new HookRig();
        rig.Add("m1", Now);
        for (var i = 0; i < OnMessageRetry.MaxAttempts; i++)
            rig.Db.BumpAttempts("m1");
        rig.Command.Outcome = static _ => false;

        await rig.Runner.RetryStuckAsync();

        Assert.Equal(OnMessageRetry.MaxAttempts + 1, rig.Attempts("m1"));
        Assert.Empty(rig.Time.Pending());
        Assert.Equal(["m1"], rig.Unread());
    }

    [Fact]
    public async Task RetryStuckAsync_RacingNotify_IsFoldedInAndNotDropped()
    {
        using var rig = new HookRig();
        rig.Add("stuck", Now);
        for (var i = 0; i < OnMessageRetry.MaxAttempts; i++)
            rig.Db.BumpAttempts("stuck");
        rig.Add("live", Now + 1);
        rig.Command.Hold = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        var notified = rig.Runner.NotifyAsync();
        var retried = rig.Runner.RetryStuckAsync();
        rig.Command.Hold.SetResult();
        await notified;
        await retried;
        await rig.Runner.SettleAsync();

        Assert.Empty(rig.Unread());
        Assert.Equal(["live", "stuck"], [.. rig.Command.Ids().Order()]);
    }

    [Fact]
    public async Task NotifyAsync_AfterStop_DoesNothing()
    {
        using var rig = new HookRig();
        rig.Add("a", Now);
        rig.Runner.Stop();

        await rig.Runner.NotifyAsync();
        await rig.Runner.RetryStuckAsync();

        Assert.Equal(0, rig.Command.Calls);
        Assert.Equal(["a"], rig.Unread());
    }

    [Fact]
    public async Task NotifyAsync_CommandThrows_CountsAsAFailure()
    {
        using var rig = new HookRig();
        rig.Add("a", Now);
        rig.Command.Outcome = static _ => throw new InvalidOperationException("spawn failed");

        await rig.Runner.NotifyAsync();

        Assert.Equal(1, rig.Attempts("a"));
        Assert.Equal([TimeSpan.FromSeconds(5)], rig.Time.Pending());
    }
}

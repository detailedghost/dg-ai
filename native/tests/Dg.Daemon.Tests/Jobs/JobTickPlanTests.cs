using System.Globalization;
using Dg.Daemon.Dispatch;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class JobTickPlanTests
{
    private static readonly TimeZoneInfo Utc = TimeZoneInfo.Utc;

    private static string Iso(DateTimeOffset at) => at.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);

    private static DateTimeOffset At(string text) => DateTimeOffset.Parse(text, CultureInfo.InvariantCulture);

    private static DispatchState Full()
    {
        var state = DispatchState.Empty;
        for (var i = 0; i < DispatchLimits.MaxConcurrentDaemonWide; i++)
            state = DispatchAdmission.TryAdmitDaemonWide(state).State;
        return state;
    }

    [Fact]
    public void Decide_NextRunAtInTheFuture_IsNotDueAndTouchesNothing()
    {
        var entry = JobEntries.Scheduled(every: "30m");

        var decision = JobTickPlan.Decide(entry, "2026-03-14T09:30:00.000Z", At("2026-03-14T09:29:59.999Z"), running: false, DispatchState.Empty, Utc);

        Assert.Equal(JobTickKind.NotDue, decision.Kind);
        Assert.Null(decision.NextRunAt);
        Assert.Equal(DispatchState.Empty, decision.Dispatch);
    }

    [Fact]
    public void Decide_FirstTickAtOrAfterNextRunAt_RunsOnceAndMovesNextRunAtOneIntervalFromNow()
    {
        var entry = JobEntries.Scheduled(every: "30m");
        var due = "2026-03-14T09:00:10.000Z";
        var ticks = new[] { At("2026-03-14T09:00:00Z"), At("2026-03-14T09:00:30Z"), At("2026-03-14T09:01:00Z") };

        var decisions = ticks.Select(now => JobTickPlan.Decide(entry, due, now, running: false, DispatchState.Empty, Utc)).ToList();

        Assert.Equal(JobTickKind.NotDue, decisions[0].Kind);
        Assert.Equal(JobTickKind.Run, decisions[1].Kind);
        Assert.Equal(Iso(ticks[1].AddMinutes(30)), decisions[1].NextRunAt);
        Assert.Equal(1, decisions[1].Dispatch.DaemonInFlight);
    }

    [Fact]
    public void Decide_NextRunAtEqualToNow_IsDue()
    {
        var entry = JobEntries.Scheduled(every: "1h");

        var decision = JobTickPlan.Decide(entry, "2026-03-14T09:00:00.000Z", At("2026-03-14T09:00:00Z"), running: false, DispatchState.Empty, Utc);

        Assert.Equal(JobTickKind.Run, decision.Kind);
    }

    [Fact]
    public void Decide_DowntimeCatchUp_RunsOnceNotOncePerMissedSlotAndSchedulesAfterNow()
    {
        var entry = JobEntries.Scheduled(schedule: "0 9 * * *");
        var now = At("2026-03-14T10:00:00Z");

        var decision = JobTickPlan.Decide(entry, "2026-03-10T09:00:00.000Z", now, running: false, DispatchState.Empty, Utc);

        Assert.Equal(JobTickKind.Run, decision.Kind);
        Assert.Equal("2026-03-15T09:00:00.000Z", decision.NextRunAt);
    }

    [Fact]
    public void Decide_RunBeforeIsStillInProgress_SkipsTheTimeAndMovesNextRunAtWithoutAdmission()
    {
        var entry = JobEntries.Scheduled(every: "5m");
        var now = At("2026-03-14T09:10:00Z");

        var decision = JobTickPlan.Decide(entry, "2026-03-14T09:05:00.000Z", now, running: true, DispatchState.Empty, Utc);

        Assert.Equal(JobTickKind.SkippedRunning, decision.Kind);
        Assert.Equal(Iso(now.AddMinutes(5)), decision.NextRunAt);
        Assert.Equal(DispatchState.Empty, decision.Dispatch);
    }

    [Fact]
    public void Decide_AdmissionDenied_LeavesNextRunAtAloneSoTheNextTickTriesAgain()
    {
        var entry = JobEntries.Scheduled(every: "5m");
        var full = Full();

        var decision = JobTickPlan.Decide(entry, "2026-03-14T09:05:00.000Z", At("2026-03-14T09:10:00Z"), running: false, full, Utc);

        Assert.Equal(JobTickKind.Denied, decision.Kind);
        Assert.Null(decision.NextRunAt);
        Assert.Equal("daemon is at capacity (max 8 concurrent invocations)", decision.Reason);
        Assert.Equal(full, decision.Dispatch);
    }

    [Fact]
    public void Decide_CronAcrossTheSpringForwardGap_KeepsTheLocalNineOclock()
    {
        var zone = TimeZoneInfo.FindSystemTimeZoneById("America/New_York");
        var entry = JobEntries.Scheduled(schedule: "0 9 * * *");

        var decision = JobTickPlan.Decide(entry, "2026-03-07T14:00:00.000Z", At("2026-03-07T15:00:00Z"), running: false, DispatchState.Empty, zone);

        Assert.Equal(JobTickKind.Run, decision.Kind);
        Assert.Equal("2026-03-08T13:00:00.000Z", decision.NextRunAt);
    }

    [Fact]
    public void Decide_CronAcrossTheFallBackOverlap_KeepsTheLocalNineOclock()
    {
        var zone = TimeZoneInfo.FindSystemTimeZoneById("America/New_York");
        var entry = JobEntries.Scheduled(schedule: "0 9 * * *");

        var decision = JobTickPlan.Decide(entry, "2026-10-31T13:00:00.000Z", At("2026-10-31T13:00:30Z"), running: false, DispatchState.Empty, zone);

        Assert.Equal("2026-11-01T14:00:00.000Z", decision.NextRunAt);
    }

    [Fact]
    public void FirstRun_IntervalJob_IsNowAndCronJobIsTheNextCronTime()
    {
        var now = At("2026-03-14T09:30:00Z");

        Assert.Equal(Iso(now), Iso(JobSchedule.FirstRun(JobEntries.Scheduled(every: "1h"), now, Utc)));
        Assert.Equal("2026-03-15T09:00:00.000Z", Iso(JobSchedule.FirstRun(JobEntries.Scheduled(schedule: "0 9 * * *"), now, Utc)));
    }
}

using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Store;

public sealed class ReducerHarnessStoreTests : IDisposable
{
    private sealed record Probe(string Id) : IDaemonMessage;

    private readonly StoreHome _home = new();

    public void Dispose() => _home.Dispose();

    private static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message switch
        {
            Probe probe => new ReduceResult(state, [new InsertMessage("probe", probe.Id, "user", "body of " + probe.Id, facts.Now), new ClaimNext("probe", facts.Now)]),
            MessageInserted inserted => new ReduceResult(state, [new Mark($"inserted:{inserted.Seq}")]),
            MessageClaimed { Message: { } claimed } => new ReduceResult(state, [new Mark($"claimed:{claimed.Id}:{claimed.Body}")]),
            EffectFailed { Effect: InsertMessage } failed => new ReduceResult(state, [new Mark("failed:" + failed.Reason)]),
            _ => new ReduceResult(state, []),
        };

    [Fact]
    public void Send_ReducerEmitsStoreEffects_TheHarnessAnswersThemWithTheRealInterpreterInTheSameTurn()
    {
        using var rig = StoreRig.Open(_home);
        var harness = new ReducerHarness(TestStates.Start(), Reduce, interpreters: [rig.Interpreter]);

        harness.Send(new Probe("m-1"));

        IDaemonEffect[] expected =
        [
            new InsertMessage("probe", "m-1", "user", "body of m-1", TestStates.Epoch),
            new Mark("inserted:1"),
            new ClaimNext("probe", TestStates.Epoch),
            new Mark("claimed:m-1:body of m-1"),
        ];
        Assert.Equal(expected, harness.Effects.ToArray());
        using var raw = RawDb.Open(_home.DbPath);
        Assert.Equal(1, RawDb.Count(raw, "SELECT COUNT(*) FROM messages WHERE id = 'm-1' AND claim_id IS NOT NULL"));
    }

    [Fact]
    public void Send_StoreEffectThatFails_ReachesTheReducerAsEffectFailedWithTheLockedReason()
    {
        using var rig = StoreRig.Open(_home, tweak: seams => seams with { BusyTimeoutMs = 200 });
        using var holder = RawDb.Open(_home.DbPath, readOnly: false);
        RawDb.Run(holder, "BEGIN IMMEDIATE");
        var harness = new ReducerHarness(TestStates.Start(), Reduce, interpreters: [rig.Interpreter]);

        harness.Send(new Probe("m-2"));

        var mark = Assert.Single(harness.Effects.OfType<Mark>());
        Assert.StartsWith("failed:", mark.Name, StringComparison.Ordinal);
        Assert.Contains("database is locked", mark.Name, StringComparison.Ordinal);
    }

    [Fact]
    public void Run_EffectThatIsNotAStoreEffect_ThrowsSoTheTurnEngineCanMakeEffectFailed()
    {
        using var rig = StoreRig.Open(_home);

        var thrown = Assert.Throws<InvalidOperationException>(() => rig.Interpreter.Run(new Mark("other"), new NullPoster()));

        Assert.Contains("Mark", thrown.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Run_SaveSessionWhileAnotherConnectionHoldsTheWriteLock_ThrowsTheLockedText()
    {
        using var rig = StoreRig.Open(_home, tweak: seams => seams with { BusyTimeoutMs = 200 });
        using var holder = RawDb.Open(_home.DbPath, readOnly: false);
        RawDb.Run(holder, "BEGIN IMMEDIATE");

        var thrown = Assert.ThrowsAny<Exception>(() => rig.SaveSession(StoreRig.Session("locked-session")));

        Assert.Contains("database is locked", thrown.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Send_SaveSessionThatFails_ReachesTheReducerAsEffectFailedAndLeavesNoRow()
    {
        using var rig = StoreRig.Open(_home, tweak: seams => seams with { BusyTimeoutMs = 200 });
        using var holder = RawDb.Open(_home.DbPath, readOnly: false);
        RawDb.Run(holder, "BEGIN IMMEDIATE");
        var save = new SaveSession(StoreRig.Session("failed-session"));
        ReduceResult Reducer(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
            message switch
            {
                Probe => new ReduceResult(state, [save]),
                EffectFailed { Effect: SaveSession } failed => new ReduceResult(state, [new Mark("failed:" + failed.Reason)]),
                _ => new ReduceResult(state, []),
            };
        var harness = new ReducerHarness(TestStates.Start(), Reducer, interpreters: [rig.Interpreter]);

        harness.Send(new Probe("p"));

        Assert.Contains("database is locked", Assert.Single(harness.Effects.OfType<Mark>()).Name, StringComparison.Ordinal);
        RawDb.Run(holder, "ROLLBACK");
        Assert.Empty(rig.LoadSessions());
    }

    [Fact]
    public void Run_CloseStores_AnswersTheShutdownStageAndLaterStoreEffectsFail()
    {
        using var rig = StoreRig.Open(_home);

        var done = rig.Run<ShutdownStageDone>(new CloseStores());

        Assert.Equal(ShutdownStage.CloseStores, done.Stage);
        Assert.ThrowsAny<Exception>(() => rig.PeekAll("probe"));
    }

    [Fact]
    public void Run_CloseStoresTwice_IsHarmlessAndReleasesTheDatabaseFile()
    {
        var rig = StoreRig.Open(_home);

        rig.Run<ShutdownStageDone>(new CloseStores());
        rig.Run<ShutdownStageDone>(new CloseStores());
        rig.Dispose();

        using var raw = RawDb.Open(_home.DbPath, readOnly: false);
        RawDb.Run(raw, "BEGIN IMMEDIATE");
        RawDb.Run(raw, "ROLLBACK");
    }

    [Fact]
    public void ToString_PersistedSessionAndTheEffectsAndMessagesThatHoldIt_NeverPrintTheToken()
    {
        const string token = "tok-secret-value-0123456789";
        var session = StoreRig.Session("redacted-session", token);
        var printed = new[]
        {
            session.ToString(),
            new SaveSession(session).ToString(),
            new ArchiveSession(session, "closed", TestStates.Epoch).ToString(),
            new SessionsLoaded([session]).ToString(),
        };

        Assert.All(printed, text => Assert.DoesNotContain(token, text, StringComparison.Ordinal));
        Assert.Contains("[redacted]", printed[0], StringComparison.Ordinal);
    }

    private sealed class NullPoster : IMessagePoster
    {
        public void Post(IDaemonMessage message) { }
    }

    [Fact]
    public void Interpreter_Handles_OnlyStoreEffects()
    {
        using var rig = StoreRig.Open(_home);

        Assert.True(rig.Interpreter.Handles(new PeekAll("probe")));
        Assert.False(rig.Interpreter.Handles(new Mark("other")));
    }
}

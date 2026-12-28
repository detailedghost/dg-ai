using Dg.Daemon.Sessions;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Sessions;

public sealed class SessionRegistryTests
{
    private static IEnumerable<IDaemonMessage> RaisedAfter(SessionRig rig, int skip) =>
        rig.EffectsOf<Raise>().Skip(skip).Select(raise => raise.Message);

    private static int RaisedCount(SessionRig rig) => rig.EffectsOf<Raise>().Count();

    [Fact]
    public void Start_AcceptedBody_RegistersAnActiveRecordBuiltFromTheMessageRandomBlock()
    {
        var rig = new SessionRig { Resolve = static cwd => $"/real{cwd}" };

        var record = rig.StartSession("/work/repo", role: "orchestrator", identity: "codex");

        var cwdResolved = rig.Messages.OfType<CwdResolved>().Single();
        var block = rig.FactsOf(cwdResolved).Random!;
        Assert.True(SessionRig.IsUuid(record.SessionId));
        Assert.Equal(SessionRig.TokenOf(block), record.Token.Reveal());
        Assert.Equal("/real/work/repo", record.Cwd);
        Assert.Equal("codex", record.AgentIdentity);
        Assert.Equal("orchestrator", record.Role);
        Assert.Equal(SessionState.Active, record.State);
        Assert.False(record.CliAttached);
        Assert.Equal(TestStates.Epoch.ToUnixTimeMilliseconds(), record.CreatedAt);
        Assert.Equal(record.CreatedAt, record.LastActivityAt);
        Assert.Equal("idle", record.Presence);
    }

    [Fact]
    public void Start_AcceptedBody_SavesTheRecordBeforeTheAnswerLeaves()
    {
        var rig = new SessionRig();

        var record = rig.StartSession();

        var saveAt = rig.Effects.ToList().FindIndex(effect => effect is SaveSession);
        var respondAt = rig.Effects.ToList().FindLastIndex(effect => effect is Respond);
        Assert.InRange(saveAt, 0, respondAt - 1);
        var saved = rig.EffectsOf<SaveSession>().Single().Session;
        Assert.Equal(record.SessionId, saved.SessionId);
        Assert.Equal("active", saved.State);
        Assert.True(saved.Token.FixedTimeEquals(record.Token));
        Assert.Equal(record.FriendlyName, saved.FriendlyName);
    }

    [Fact]
    public void List_ThreeSessions_AreInCreationOrderAndCarryNoToken()
    {
        var rig = new SessionRig();
        var ids = new[] { rig.StartSession().SessionId, rig.StartSession().SessionId, rig.StartSession().SessionId };

        var listed = rig.State.Sessions.List();

        Assert.Equal(ids, listed.Select(summary => summary.SessionId));
        Assert.DoesNotContain(typeof(SessionSummary).GetProperties(), property => property.Name.Contains("Token", StringComparison.Ordinal));
    }

    [Fact]
    public void List_AfterTheMapIsLoadedFromTheStore_KeepsTheStoredOrder()
    {
        var rig = new SessionRig();
        var stored = new[] { "zeta", "alpha", "mid" }.Select(id => Persisted(id, id.ToUpperInvariant())).ToList();

        rig.Send(new SessionsLoaded(stored));

        Assert.Equal(["zeta", "alpha", "mid"], rig.State.Sessions.List().Select(summary => summary.SessionId));
    }

    private static PersistedSession Persisted(string id, string? name, string state = "active") =>
        new()
        {
            SessionId = id,
            Token = new Dg.Core.Credentials.Secret($"token-of-{id}-0123456789"),
            Cwd = "/work/repo",
            AgentIdentity = "claude",
            FriendlyName = name,
            Role = "agent",
            State = state,
            CliAttached = false,
            CreatedAt = 1,
            LastActivityAt = 1,
        };

    [Theory]
    [InlineData(CloseReason.Cli, "cli")]
    [InlineData(CloseReason.Canvas, "canvas")]
    [InlineData(CloseReason.Expired, "expired")]
    public void Close_ArchivingReason_ArchivesRemovesTheTokenFileAndRaisesTheTwoEvents(CloseReason reason, string wire)
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        rig.Clear();
        var before = RaisedCount(rig);

        rig.Send(new CloseSession(record.SessionId, reason));

        var archive = rig.EffectsOf<ArchiveSession>().Single();
        Assert.Equal(wire, archive.Reason);
        Assert.Equal(record.SessionId, archive.Session.SessionId);
        Assert.Equal(record.SessionId, rig.EffectsOf<RemoveSessionToken>().Single().SessionId);
        Assert.Empty(rig.EffectsOf<SaveSession>());
        var raised = RaisedAfter(rig, before).ToList();
        Assert.Equal(new SessionClosed(record.SessionId, reason), raised[0]);
        Assert.IsType<SessionsChanged>(raised[1]);
        Assert.Equal(CloseReasons.Wire(reason), wire);
    }

    [Fact]
    public void Close_DaemonShutdown_SavesTheSessionAsActiveWithNoClaimAndNeverRemovesTheTokenFile()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        rig.Send(new CliAttached(record.SessionId));
        rig.Clear();

        rig.Send(new CloseSession(record.SessionId, CloseReason.DaemonShutdown));

        var saved = rig.EffectsOf<SaveSession>().Single().Session;
        Assert.Equal("active", saved.State);
        Assert.False(saved.CliAttached);
        Assert.Empty(rig.EffectsOf<ArchiveSession>());
        Assert.Empty(rig.EffectsOf<RemoveSessionToken>());
        Assert.Contains(rig.EffectsOf<Raise>(), raise => raise.Message.Equals(new SessionClosed(record.SessionId, CloseReason.DaemonShutdown)));
    }

    [Fact]
    public void CloseAll_Shutdown_ClosesEachSessionInCreationOrder()
    {
        var rig = new SessionRig();
        var ids = new[] { rig.StartSession().SessionId, rig.StartSession().SessionId };
        rig.Clear();

        rig.Send(new CloseAllSessions(CloseReason.DaemonShutdown));

        Assert.Equal(ids, rig.EffectsOf<SaveSession>().Select(save => save.Session.SessionId));
        Assert.Equal(0, rig.State.Sessions.ActiveCount);
    }

    [Fact]
    public void Close_SecondTimeOrUnknownId_DoesNothing()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        rig.Send(new CloseSession(record.SessionId, CloseReason.Cli));
        rig.Clear();

        rig.Send(new CloseSession(record.SessionId, CloseReason.Cli));
        rig.Send(new CloseSession("never-seen", CloseReason.Cli));

        Assert.Empty(rig.Effects);
    }

    [Fact]
    public void Close_ClosedRecord_StaysVisibleToGetButNotToListCountOrTokenChecks()
    {
        var rig = new SessionRig();
        var first = rig.StartSession();
        var second = rig.StartSession();

        rig.Send(new CloseSession(first.SessionId, CloseReason.Cli));

        Assert.Equal(SessionState.Closed, rig.State.Sessions.Get(first.SessionId)!.State);
        Assert.Equal(1, rig.State.Sessions.ActiveCount);
        Assert.Equal([second.SessionId], rig.State.Sessions.List().Select(summary => summary.SessionId));
        Assert.False(rig.State.Sessions.TokenIsLive(first.Token.Reveal()));
        Assert.True(rig.State.Sessions.TokenIsLive(second.Token.Reveal()));
        Assert.Null(rig.State.Sessions.Get("never-seen"));
    }

    [Fact]
    public void TokenIsLive_EmptyAndDifferentLengthTokens_AreFalseWithoutThrowing()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        var live = record.Token.Reveal();

        Assert.True(rig.State.Sessions.TokenIsLive(live));
        Assert.False(rig.State.Sessions.TokenIsLive(""));
        Assert.False(rig.State.Sessions.TokenIsLive(live + "x"));
        Assert.False(rig.State.Sessions.TokenIsLive(live[..^1]));
    }

    [Fact]
    public void Touch_ActiveSession_RefreshesTheClockAndSavesOnEveryCall()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        rig.Clear();
        rig.Now = TestStates.Epoch.AddSeconds(5);

        rig.Send(new SessionTouched(record.SessionId));
        rig.Send(new SessionTouched(record.SessionId));

        Assert.Equal(rig.Now.ToUnixTimeMilliseconds(), rig.State.Sessions.Get(record.SessionId)!.LastActivityAt);
        Assert.Equal(2, rig.EffectsOf<SaveSession>().Count());
    }

    [Fact]
    public void Touch_UnknownOrClosedSession_ChangesNothing()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        rig.Send(new CloseSession(record.SessionId, CloseReason.Cli));
        var closedAt = rig.State.Sessions.Get(record.SessionId)!.LastActivityAt;
        rig.Clear();
        rig.Now = TestStates.Epoch.AddSeconds(30);

        rig.Send(new SessionTouched(record.SessionId));
        rig.Send(new SessionTouched("never-seen"));

        Assert.Empty(rig.Effects);
        Assert.Equal(closedAt, rig.State.Sessions.Get(record.SessionId)!.LastActivityAt);
    }

    [Fact]
    public void CliAttached_FirstTimeRaisesChangedOnceAndASecondCallWhileAttachedRaisesNothing()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        var before = RaisedCount(rig);

        rig.Send(new CliAttached(record.SessionId));
        var afterFirst = RaisedCount(rig);
        rig.Send(new CliAttached(record.SessionId));

        Assert.Equal(1, afterFirst - before);
        Assert.Equal(afterFirst, RaisedCount(rig));
        Assert.Equal("cli", rig.State.Sessions.Get(record.SessionId)!.Presence);
    }

    [Fact]
    public void CliAttached_AfterAQuietPeriod_RaisesChangedAgainAndClearsTheQuietClock()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        rig.Send(new CliAttached(record.SessionId));
        rig.Send(new CliQuiet(record.SessionId));
        Assert.NotNull(rig.State.Sessions.Get(record.SessionId)!.CliQuietSince);
        var before = RaisedCount(rig);

        rig.Send(new CliAttached(record.SessionId));

        Assert.Equal(1, RaisedCount(rig) - before);
        Assert.Null(rig.State.Sessions.Get(record.SessionId)!.CliQuietSince);
        Assert.Null(rig.State.Sessions.Get(record.SessionId)!.CliDetachedAt);
    }

    [Fact]
    public void CliAttached_UnknownOrClosedSession_RaisesNothing()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        rig.Send(new CloseSession(record.SessionId, CloseReason.Cli));
        var before = RaisedCount(rig);

        rig.Send(new CliAttached(record.SessionId));
        rig.Send(new CliAttached("never-seen"));

        Assert.Equal(before, RaisedCount(rig));
    }

    [Fact]
    public void CliQuiet_LastSocketGoes_RaisesChangedOnceAndOnlyWhileAttachedAndNotYetQuiet()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        var start = RaisedCount(rig);
        rig.Send(new CliQuiet(record.SessionId));
        Assert.Equal(start, RaisedCount(rig));
        rig.Send(new CliAttached(record.SessionId));
        var attached = RaisedCount(rig);

        rig.Send(new CliQuiet(record.SessionId));
        var quiet = RaisedCount(rig);
        rig.Send(new CliQuiet(record.SessionId));
        rig.Send(new CliQuiet("never-seen"));

        Assert.Equal(1, quiet - attached);
        Assert.Equal(quiet, RaisedCount(rig));
        Assert.Equal(rig.Now.ToUnixTimeMilliseconds(), rig.State.Sessions.Get(record.SessionId)!.CliQuietSince);
    }

    [Fact]
    public void CliDetached_AttachedSession_RaisesAgentGoneThenChangedAndWalksPresenceToGone()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        rig.Send(new CliAttached(record.SessionId));
        Assert.Equal("cli", rig.State.Sessions.Get(record.SessionId)!.Presence);
        var before = RaisedCount(rig);

        rig.Send(new CliDetached(record.SessionId));

        var raised = RaisedAfter(rig, before).ToList();
        Assert.Equal(new AgentGone(record.SessionId), raised[0]);
        Assert.IsType<SessionsChanged>(raised[1]);
        var after = rig.State.Sessions.Get(record.SessionId)!;
        Assert.False(after.CliAttached);
        Assert.Equal(rig.Now.ToUnixTimeMilliseconds(), after.CliDetachedAt);
        Assert.Equal("gone", after.Presence);
    }

    [Fact]
    public void CliDetached_NotAttachedOrAlreadyDetachedOrUnknown_RaisesNothing()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        var before = RaisedCount(rig);
        rig.Send(new CliDetached(record.SessionId));
        rig.Send(new CliDetached("never-seen"));
        rig.Send(new CliAttached(record.SessionId));
        rig.Send(new CliDetached(record.SessionId));
        var settled = RaisedCount(rig);

        rig.Send(new CliDetached(record.SessionId));

        Assert.Equal(settled, RaisedCount(rig));
        Assert.True(settled - before > 0);
    }

    [Fact]
    public void Start_AtCapacity_Answers429NamingTheCapAndLeavesTheRegistryWhole()
    {
        var rig = new SessionRig(state => state with { Sessions = SessionsState.Empty with { Config = new SessionConfig { MaxSessions = 2 } } });
        rig.StartSession();
        rig.StartSession();

        var refused = rig.Post("/start", $$"""{"cwd":"{{SessionRig.Cwd}}"}""");
        var again = rig.Post("/start", $$"""{"cwd":"{{SessionRig.Cwd}}"}""");

        Assert.Equal(429, refused.Status);
        Assert.Equal("refused: daemon already holds the maximum of 2 active sessions", Heads.Text(refused));
        Assert.Equal(429, again.Status);
        Assert.Equal(2, rig.State.Sessions.ActiveCount);
    }

    [Fact]
    public void Start_CapacityCountsActiveSessionsOnly()
    {
        var rig = new SessionRig(state => state with { Sessions = SessionsState.Empty with { Config = new SessionConfig { MaxSessions = 1 } } });
        var first = rig.StartSession();
        rig.Send(new CloseSession(first.SessionId, CloseReason.Cli));

        Assert.Equal(200, rig.Post("/start", $$"""{"cwd":"{{SessionRig.Cwd}}"}""").Status);
    }

    [Theory]
    [InlineData("-1", 0)]
    [InlineData("99999999999", 60_000)]
    [InlineData("250", 250)]
    public void SessionConfig_FromEnv_KeepsTheExtensionLinkWaitInsideTheTimerRange(string raw, long expected)
    {
        var config = SessionConfig.FromEnv(new Dictionary<string, string?> { ["DG_EXTENSION_LINK_WAIT_MS"] = raw });

        Assert.Equal(expected, config.ExtensionLinkWaitMs);
    }

    [Fact]
    public void SessionConfig_FromEnv_ReadsTheLimitsOnceWithTheBunNumberRule()
    {
        var env = new Dictionary<string, string?> { ["DG_MAX_SESSIONS"] = "3", ["DG_SESSION_TTL_MS"] = "500", ["DG_ARCHIVE_MAX_ROWS"] = "junk", ["DG_IDLE_TTL_MS"] = "200" };

        var config = SessionConfig.FromEnv(env);

        Assert.Equal(3, config.MaxSessions);
        Assert.Equal(500, config.SessionTtlMs);
        Assert.Equal(200, config.IdleTtlMs);
        Assert.Equal(new SessionConfig().ArchiveMaxRows, config.ArchiveMaxRows);
        Assert.Equal(256, new SessionConfig().MaxSessions);
    }

    [Fact]
    public void Loaded_ActiveRowsOnly_AreRestoredAndNamedRowsKeepTheirNames()
    {
        var rig = new SessionRig();

        rig.Send(new SessionsLoaded([Persisted("one", "amber-otter"), Persisted("two", "teal-fox", state: "archived"), Persisted("three", "plum-seal")]));

        Assert.Equal(["one", "three"], rig.State.Sessions.List().Select(summary => summary.SessionId));
        Assert.Equal("amber-otter", rig.State.Sessions.Get("one")!.FriendlyName);
        Assert.Empty(rig.EffectsOf<SaveSession>());
    }

    [Fact]
    public void Loaded_RowSavedBeforeNamesExisted_GetsAFreshNameAndIsSaved()
    {
        var rig = new SessionRig { Fixed = SessionRig.BlockWithDraws(0) };

        rig.Send(new SessionsLoaded([Persisted("legacy-1", null)]));

        var name = $"{FriendlyNames.Colors[0]}-{FriendlyNames.Animals[0]}";
        Assert.Equal(name, rig.State.Sessions.Get("legacy-1")!.FriendlyName);
        Assert.Equal(name, rig.EffectsOf<SaveSession>().Single().Session.FriendlyName);
    }

    [Fact]
    public void Start_AfterARestoredSessionHoldsAName_DoesNotReuseThatName()
    {
        var rig = new SessionRig { Fixed = SessionRig.BlockWithDraws(0) };
        var name = $"{FriendlyNames.Colors[0]}-{FriendlyNames.Animals[0]}";
        rig.Send(new SessionsLoaded([Persisted("kept", name)]));

        var fresh = rig.StartSession();

        Assert.NotEqual(name, fresh.FriendlyName);
    }

    [Fact]
    public void Start_TwoLiveSessionsWithTheSameDraws_GetDifferentNamesAndAClosedNameIsFreed()
    {
        var rig = new SessionRig();
        var draws = SessionRig.BlockWithDraws(0).NameDraws;
        rig.Fixed = SessionRig.BlockFor(1) with { NameDraws = draws };
        var first = rig.StartSession();
        rig.Fixed = SessionRig.BlockFor(2) with { NameDraws = draws };
        var second = rig.StartSession();

        Assert.NotEqual(first.SessionId, second.SessionId);
        Assert.NotEqual(first.FriendlyName, second.FriendlyName);
        Assert.Equal(2, rig.State.Sessions.ActiveCount);

        rig.Send(new CloseSession(first.SessionId, CloseReason.Cli));
        rig.Fixed = SessionRig.BlockFor(3) with { NameDraws = draws };
        var third = rig.StartSession();

        Assert.Equal(first.FriendlyName, third.FriendlyName);
        Assert.Equal(SessionState.Active, rig.State.Sessions.Get(second.SessionId)!.State);
        Assert.Equal(second.FriendlyName, rig.State.Sessions.Get(second.SessionId)!.FriendlyName);
        Assert.Equal(2, rig.State.Sessions.ActiveCount);
    }

    [Fact]
    public void Start_FractionalMaxSessions_AllowsTheRoundedUpCountAndPrintsTheNumberAsJavaScriptDoes()
    {
        var config = SessionConfig.FromEnv(new Dictionary<string, string?> { ["DG_MAX_SESSIONS"] = "2.5" });
        var rig = new SessionRig(state => state with { Sessions = SessionsState.Empty with { Config = config } });

        for (var i = 0; i < 3; i++)
            rig.StartSession();
        var refused = rig.Post("/start", $$"""{"cwd":"{{SessionRig.Cwd}}"}""");

        Assert.Equal(3, rig.State.Sessions.ActiveCount);
        Assert.Equal(429, refused.Status);
        Assert.Equal("refused: daemon already holds the maximum of 2.5 active sessions", SessionRig.Text(refused));
    }

    [Fact]
    public void SessionsClear_ArchiveMaintenanceFails_AnswersInternalErrorAndClearsThePendingRequest()
    {
        var rig = new SessionRig { FailStore = static effect => effect is MaintainArchive };
        rig.StartSession();

        var answer = rig.Request("POST", "/sessions/clear", "{}", SessionRig.JsonHeaders, owner: true);

        Assert.Equal(500, answer.Status);
        Assert.Equal("internal error", SessionRig.Text(answer));
        Assert.True(answer.NoSniff);
        Assert.Empty(rig.State.Http.Pending);
    }

    [Fact]
    public void Name_StaysTheSameThroughTouchAndAttach()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();

        rig.Send(new SessionTouched(record.SessionId));
        rig.Send(new CliAttached(record.SessionId));

        Assert.Equal(record.FriendlyName, rig.State.Sessions.Get(record.SessionId)!.FriendlyName);
        Assert.Equal(record.FriendlyName, rig.State.Sessions.List().Single().FriendlyName);
    }

    [Theory]
    [InlineData("\0")]
    [InlineData("\u00e9")]
    [InlineData(" ")]
    public void TokenIsLive_LiveTokenWithAnythingAppendedOrPrepended_IsFalse(string extra)
    {
        var rig = new SessionRig();
        var token = rig.StartSession().Token.Reveal();

        Assert.True(rig.State.Sessions.TokenIsLive(token));
        Assert.False(rig.State.Sessions.TokenIsLive(token + extra));
        Assert.False(rig.State.Sessions.TokenIsLive(extra + token));
        Assert.False(rig.State.Sessions.TokenIsLive(token[..^1]));
    }

    [Fact]
    public void CloseAll_Shutdown_SavesEveryRecordWithNoClaimWhateverItsPresence()
    {
        var rig = new SessionRig();
        var idle = rig.StartSession();
        var attached = rig.StartSession();
        var gone = rig.StartSession();
        rig.Send(new CliAttached(attached.SessionId));
        rig.Send(new CliAttached(gone.SessionId));
        rig.Send(new CliDetached(gone.SessionId));
        rig.Clear();

        rig.Send(new CloseAllSessions(CloseReason.DaemonShutdown));

        var saved = rig.EffectsOf<SaveSession>().Select(save => save.Session).ToList();
        Assert.Equal([idle.SessionId, attached.SessionId, gone.SessionId], saved.Select(session => session.SessionId));
        Assert.All(saved, session => Assert.Equal("active", session.State));
        Assert.All(saved, session => Assert.False(session.CliAttached));
        Assert.Empty(rig.EffectsOf<RemoveSessionToken>());
        Assert.Empty(rig.EffectsOf<ArchiveSession>());
    }

    [Theory]
    [InlineData(CloseReason.Cli)]
    [InlineData(CloseReason.Canvas)]
    [InlineData(CloseReason.Expired)]
    public void CloseAll_AnyReasonButShutdown_RemovesTheTokenFileOfEachSessionAndSavesNone(CloseReason reason)
    {
        var rig = new SessionRig();
        var ids = new[] { rig.StartSession().SessionId, rig.StartSession().SessionId };
        rig.Clear();

        rig.Send(new CloseAllSessions(reason));

        Assert.Equal(ids, rig.EffectsOf<RemoveSessionToken>().Select(remove => remove.SessionId));
        Assert.Equal(ids, rig.EffectsOf<ArchiveSession>().Select(archive => archive.Session.SessionId));
        Assert.Empty(rig.EffectsOf<SaveSession>());
    }

    [Fact]
    public void SessionsClear_WalPageCountFails_AnswersInternalErrorAndClearsTheMaintenanceState()
    {
        var rig = new SessionRig { FailStore = static effect => effect is WalPageCount };
        rig.StartSession();

        var answer = rig.Request("POST", "/sessions/clear", "{}", SessionRig.JsonHeaders, owner: true);

        Assert.Equal(500, answer.Status);
        Assert.Equal("internal error", SessionRig.Text(answer));
        Assert.Null(rig.State.Sessions.Maintenance);
        Assert.Empty(rig.State.Http.Pending);
    }

    [Fact]
    public void SessionsClear_ArchiveSessionFails_KeepsTheTokenFileAnnouncesNothingStopsTheClearAndAnswersInternalError()
    {
        var rig = new SessionRig();
        var first = rig.StartSession();
        var second = rig.StartSession();
        rig.FailStore = effect => effect is ArchiveSession archive && archive.Session.SessionId == first.SessionId;
        rig.Clear();

        var answer = rig.Request("POST", "/sessions/clear", "{}", SessionRig.JsonHeaders, owner: true);

        Assert.Equal(500, answer.Status);
        Assert.Equal("internal error", SessionRig.Text(answer));
        Assert.DoesNotContain(rig.EffectsOf<RemoveSessionToken>(), remove => remove.SessionId == first.SessionId);
        Assert.DoesNotContain(rig.EffectsOf<Raise>(), raise => raise.Message is SessionClosed { SessionId: var id } && id == first.SessionId);
        Assert.DoesNotContain(rig.EffectsOf<Raise>(), raise => raise.Message is SessionsChanged);
        Assert.DoesNotContain(rig.EffectsOf<ArchiveSession>(), archive => archive.Session.SessionId == second.SessionId);
        Assert.Empty(rig.EffectsOf<RemoveSessionToken>());
        Assert.Equal(SessionState.Closed, rig.State.Sessions.Get(first.SessionId)!.State);
        Assert.Equal(SessionState.Active, rig.State.Sessions.Get(second.SessionId)!.State);
        Assert.Null(rig.State.Sessions.Maintenance);
        Assert.Empty(rig.State.Http.Pending);
    }

    [Fact]
    public void SessionsClear_TwoHundredSessions_ClosesAllWithinTheDepthCut()
    {
        var rig = new SessionRig();
        var ids = Enumerable.Range(0, 200).Select(_ => rig.StartSession().SessionId).ToList();
        rig.Clear();

        var answer = rig.Request("POST", "/sessions/clear", "{}", SessionRig.JsonHeaders, owner: true);

        Assert.Equal(200, answer.Status);
        Assert.DoesNotContain(rig.Log, line => line.Contains("turn depth exceeded", StringComparison.Ordinal));
        Assert.All(ids, id => Assert.Equal(SessionState.Closed, rig.State.Sessions.Get(id)!.State));
        Assert.Equal(200, rig.EffectsOf<RemoveSessionToken>().Count());
        Assert.Equal(0, rig.State.Sessions.ActiveCount);
    }
}

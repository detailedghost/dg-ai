using Dg.Core.Json;
using Dg.Core.Credentials;
using Dg.Daemon.Crypto;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Rig;

internal sealed class StoreRig : IDisposable
{
    private StoreRig(StoreHome home, StoreOpened opened, ScriptedRandom random, ManualTimeProvider time)
    {
        Home = home;
        Opened = opened;
        Random = random;
        Time = time;
    }

    public StoreHome Home { get; }

    public List<IDaemonMessage> Posted { get; } = [];

    public StoreOpened Opened { get; }

    public StoreInterpreter Interpreter => Opened.Interpreter;

    public ScriptedRandom Random { get; }

    public ManualTimeProvider Time { get; }

    public DateTimeOffset Now => Time.GetUtcNow();

    public static StoreRig Open(
        StoreHome home,
        ScriptedRandom? random = null,
        ManualTimeProvider? time = null,
        Func<StoreSeams, StoreSeams>? tweak = null
    )
    {
        var script = random ?? ScriptedRandom.Counting();
        var clock = time ?? new ManualTimeProvider(TestStates.Epoch);
        var seams = new StoreSeams(home.Env) { Random = script, Time = clock };
        if (tweak is not null)
            seams = tweak(seams);
        var outcome = StoreBootstrap.Open(home.Paths, seams);
        return new StoreRig(home, Assert.IsType<StoreOpened>(outcome), script, clock);
    }

    public static AStoreOpenOutcome TryOpen(StoreHome home, StoreSeams? seams = null) =>
        StoreBootstrap.Open(home.Paths, seams ?? new StoreSeams(home.Env));

    public T Run<T>(IStoreEffect effect)
        where T : IDaemonMessage =>
        Assert.IsType<T>(Interpreter.Run(effect, new RecordingPoster(Posted)));

    public IDaemonMessage Run(IStoreEffect effect) => Interpreter.Run(effect, new RecordingPoster(Posted))!;

    public MessageInserted InsertMessage(string sessionId, string id, string role, string body, DateTimeOffset? at = null, string? attachmentId = null, string? subagentName = null) =>
        Run<MessageInserted>(new InsertMessage(sessionId, id, role, body, at ?? Now) { AttachmentId = attachmentId, SubagentName = subagentName });

    public ClaimedMessage? ClaimNext(string sessionId, DateTimeOffset? at = null) =>
        Run<MessageClaimed>(new ClaimNext(sessionId, at ?? Now)).Message;

    public bool Ack(string sessionId, string claimId, DateTimeOffset? at = null) =>
        Run<MessageAckResult>(new AckMessage(sessionId, claimId, at ?? Now)).Acked;

    public IReadOnlyList<PeekedMessage> PeekAll(string sessionId) =>
        Run<MessagesPeeked>(new PeekAll(sessionId)).Messages;

    public IReadOnlyList<PeekedMessage> PeekTail(string sessionId, int limit) =>
        Run<MessagesPeeked>(new PeekTail(sessionId, limit)).Messages;

    public IReadOnlyList<PeekedMessage> PeekTailForHistory(string sessionId, int overheadBytes, int maxRows) =>
        Run<MessagesPeeked>(new PeekTailForHistory(sessionId, overheadBytes, maxRows)).Messages;

    public long PruneMessages(int limit) => Run<CountResult>(new PruneMessages(limit)).Count;

    public long RecoverStaleClaims() => Run<CountResult>(new RecoverStaleClaims()).Count;

    public StatusEventInserted InsertStatusEvent(string sessionId, string state, DateTimeOffset? at = null) =>
        Run<StatusEventInserted>(new InsertStatusEvent(sessionId, state, at ?? Now));

    public IReadOnlyList<StatusEvent> PeekStatusEvents(string sessionId) =>
        Run<StatusEventsPeeked>(new PeekStatusEvents(sessionId)).Events;

    public void SaveSession(PersistedSession session) => Run<StoreAcked>(new SaveSession(session));

    public IReadOnlyList<PersistedSession> LoadSessions() => Run<SessionsLoaded>(new LoadSessions()).Sessions;

    public void ArchiveSession(PersistedSession session, string reason, DateTimeOffset? at = null) =>
        Run<StoreAcked>(new ArchiveSession(session, reason, at ?? Now));

    public ArchivePruneCounts PruneArchive(DateTimeOffset at, int maxRows, long ttlMs) =>
        Run<ArchivePruned>(new PruneArchive(at, maxRows, ttlMs)).Counts;

    public void EnsureSessionRow(string sessionId, DateTimeOffset? at = null) =>
        Run<StoreAcked>(new EnsureSessionRow(sessionId, at ?? Now));

    public static PersistedSession Session(string id, string token = "session-token-value", long createdAt = 1_000) =>
        new()
        {
            SessionId = id,
            Token = new Secret(token),
            Cwd = "/work/app",
            AgentIdentity = "claude",
            Role = "agent",
            State = "active",
            CliAttached = false,
            CreatedAt = createdAt,
            LastActivityAt = createdAt,
        };

    public AgentMessageInserted InsertAgentMessage(string senderSessionId, string senderIdentity, string recipientIdentity, string id, string body, DateTimeOffset? at = null) =>
        Run<AgentMessageInserted>(new InsertAgentMessage(senderSessionId, senderIdentity, recipientIdentity, id, body, at ?? Now));

    public ClaimedAgentMessage? ClaimNextAgentMessage(string identity, string sessionId, DateTimeOffset? at = null) =>
        Run<AgentMessageClaimed>(new ClaimNextAgentMessage(identity, sessionId, at ?? Now)).Message;

    public bool AckAgentMessage(string identity, string claimId, DateTimeOffset? at = null) =>
        Run<AgentMessageAckResult>(new AckAgentMessage(identity, claimId, at ?? Now)).Acked;

    public long PruneAgentMessages(DateTimeOffset? at = null) => Run<CountResult>(new PruneAgentMessages(at ?? Now)).Count;

    public void SaveCommandManifest(string sessionId, JsValue commands, IReadOnlyList<string> subagents, DateTimeOffset? at = null) =>
        Run<StoreAcked>(new SaveCommandManifest(sessionId, commands, subagents, at ?? Now));

    public CommandManifestRead ReadCommandManifest(string sessionId) => Run<CommandManifestRead>(new ReadCommandManifest(sessionId));

    public void Dispose() => Opened.Interpreter.Dispose();

    private sealed class RecordingPoster(List<IDaemonMessage> sink) : IMessagePoster
    {
        public void Post(IDaemonMessage message) => sink.Add(message);
    }
}

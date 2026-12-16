using System.Buffers;
using System.Globalization;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Core.Redact;
using Dg.Daemon.Crypto;
using Dg.Daemon.Runtime;
using Dg.Daemon.Serve;
using Dg.Daemon.State;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Store;

public sealed partial class StoreInterpreter : IEffectInterpreter, IDisposable
{
    private const string TokenDomain = "session-token";
    private const string MessageDomain = "message-body";
    private const string StatusDomain = "status-progress";
    private const string AgentMessageDomain = "agent-message-body";
    private const string ManifestDomain = "command-manifest";
    private const string SubagentDomain = "subagent-list";

    private readonly CipherBox _box;
    private readonly int _formatVersion;
    private readonly IRandomSource _random;
    private readonly TimeProvider _time;
    private readonly double _claimLeaseMs;
    private readonly Action<string>? _warn;
    private readonly byte[] _blindIndexKey;
    private bool _disposed;

    internal StoreInterpreter(
        DaemonDb db,
        CipherBox box,
        CryptoMeta meta,
        IRandomSource random,
        TimeProvider time,
        double claimLeaseMs,
        Action<string>? warn,
        byte[] blindIndexKey
    )
    {
        _blindIndexKey = blindIndexKey;
        Db = db;
        _box = box;
        _formatVersion = meta.FormatVersion;
        _random = random;
        _time = time;
        _claimLeaseMs = claimLeaseMs;
        _warn = warn;
    }

    public DaemonDb Db { get; }

    public long DecryptCount => _box.DecryptCount;

    public bool Handles(IDaemonEffect effect) => effect is IStoreEffect;

    public int RecoverClaims() => Db.RecoverStaleClaims();

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster) =>
        effect switch
        {
            EnsureSessionRow ensure => Acked(ensure, () => Db.EnsureSessionRow(ensure.SessionId, ensure.At)),
            SaveSession save => Acked(save, () => Save(save.Session)),
            LoadSessions => new SessionsLoaded(Load()),
            ArchiveSession archive => Acked(archive, () => Db.ArchiveSession(archive.Session, archive.Reason, archive.Session.ClosedAt ?? archive.At.ToUnixTimeMilliseconds())),
            PruneArchive prune => new ArchivePruned(Db.PruneArchive(prune.At.ToUnixTimeMilliseconds(), prune.MaxRows, prune.TtlMs)),
            MaintainArchive maintain => Maintain(maintain),
            WalPageCount wal => new CountResult(wal, Db.WalPageCount()),
            CheckpointPassive checkpoint => Acked(checkpoint, Db.CheckpointPassive),
            InsertMessage insert => Insert(insert),
            ClaimNext claim => Claim(claim),
            AckMessage ack => new MessageAckResult(ack.SessionId, Db.AckMessage(ack.SessionId, ack.ClaimId, ack.At.ToUnixTimeMilliseconds())),
            PeekAll peek => new MessagesPeeked(peek.SessionId, Peek(peek.SessionId, MessageSql.PeekAll, [("$sessionId", peek.SessionId)])),
            PeekTail tail => new MessagesPeeked(tail.SessionId, PeekTailRows(tail)),
            PeekTailForHistory history => new MessagesPeeked(history.SessionId, History(history)),
            PruneMessages prune => new CountResult(prune, Db.PruneMessages(prune.Limit)),
            RecoverStaleClaims recover => new CountResult(recover, Db.RecoverStaleClaims()),
            InsertStatusEvent status => InsertStatus(status),
            PeekStatusEvents peek => new StatusEventsPeeked(peek.SessionId, PeekStatus(peek.SessionId)),
            InsertAgentMessage insert => InsertAgent(insert),
            ClaimNextAgentMessage claim => ClaimAgent(claim),
            AckAgentMessage ack => new AgentMessageAckResult(ack.Identity, Db.AckAgentMessage(ack.Identity, ack.ClaimId, ack.At.ToUnixTimeMilliseconds())),
            PruneAgentMessages prune => new CountResult(prune, Db.PruneAgentMessages(prune.At.AddDays(-StoreLimits.AgentMessageRetentionDays))),
            SaveCommandManifest save => Acked(save, () => SaveManifest(save)),
            ReadCommandManifest read => ReadManifest(read.SessionId),
            ReadSubagentNames read => new SubagentNamesRead(read, ReadSubagents(read.SessionId)),
            Relay.InboxStoreCall call => Inbox(call),
            CloseStores => Close(),
            IStoreEffect store when RunOverwatch(store) is { } overwatch => overwatch,
            IStoreEffect store when RunJobs(store) is { } result => result,
            _ => throw new InvalidOperationException($"the store interpreter does not run {effect.GetType().Name}"),
        };

    public void Dispose()
    {
        if (_disposed)
            return;
        _disposed = true;
        System.Security.Cryptography.CryptographicOperations.ZeroMemory(_blindIndexKey);
        Db.Dispose();
        _box.Dispose();
    }

    private static StoreAcked Acked(IStoreEffect effect, Action action)
    {
        action();
        return new StoreAcked(effect);
    }

    private ShutdownStageDone Close()
    {
        Dispose();
        return new ShutdownStageDone(ShutdownStage.CloseStores);
    }

    private byte[] AadFor(string domain, string sessionId, string rowId) => Aad.Build(domain, sessionId, rowId, _formatVersion);

    private void Save(PersistedSession session)
    {
        var token = _box.EncryptRecord(session.Token.Reveal(), AadFor(TokenDomain, session.SessionId, session.SessionId));
        SecretRegistry.Default.Note(session.Token.Reveal());
        Db.SaveSession(session, token);
    }

    private List<PersistedSession> Load()
    {
        var loaded = new List<PersistedSession>();
        var fallback = _time.GetUtcNow().ToUnixTimeMilliseconds();
        foreach (var row in Db.LoadSessionRows())
        {
            if (string.IsNullOrEmpty(row.Cwd) || string.IsNullOrEmpty(row.AgentIdentity) || row.Role is not ("agent" or "orchestrator"))
                continue;
            string token;
            try
            {
                token = _box.DecryptText(row.Ciphertext, row.Nonce, row.Tag, AadFor(TokenDomain, row.Id, row.Id));
            }
            catch (EnvelopeException)
            {
                continue;
            }
            SecretRegistry.Default.Note(token);
            var createdAt = row.CreatedAtMs ?? fallback;
            loaded.Add(
                new PersistedSession
                {
                    SessionId = row.Id,
                    Token = new Secret(token),
                    Cwd = row.Cwd,
                    AgentIdentity = row.AgentIdentity,
                    FriendlyName = string.IsNullOrEmpty(row.FriendlyName) ? null : row.FriendlyName,
                    Workset = string.IsNullOrEmpty(row.Workset) ? null : row.Workset,
                    Role = row.Role,
                    State = "active",
                    CliAttached = row.CliAttached == 1,
                    CreatedAt = createdAt,
                    LastActivityAt = row.LastActivityAt ?? createdAt,
                    CliQuietSince = row.CliQuietSince,
                    CliDetachedAt = row.CliDetachedAt,
                    ClosedAt = row.ClosedAt,
                }
            );
        }
        return loaded;
    }

    private ArchivePruned Maintain(MaintainArchive maintain)
    {
        var counts = Db.PruneArchive(maintain.At.ToUnixTimeMilliseconds(), maintain.MaxRows, maintain.TtlMs);
        if (counts.Sessions > 0 || maintain.WalPages >= maintain.WalThreshold)
            Db.CheckpointPassive();
        return new ArchivePruned(counts);
    }

    private MessageInserted Insert(InsertMessage insert)
    {
        var body = _box.EncryptRecord(insert.Body, AadFor(MessageDomain, insert.SessionId, insert.Id));
        var seq = Db.InsertMessage(insert.SessionId, insert.Id, insert.Role, insert.At, body, insert.AttachmentId, insert.SubagentName);
        return new MessageInserted(insert.SessionId, seq);
    }

    private byte[] AgentAad(string from, string to, string rowId)
    {
        var buffer = new ArrayBufferWriter<byte>(64);
        var writer = new JsJsonWriter(buffer);
        writer.BeginArray();
        writer.String(from);
        writer.String(to);
        writer.EndArray();
        return AadFor(AgentMessageDomain, System.Text.Encoding.UTF8.GetString(buffer.WrittenSpan), rowId);
    }

    private AgentMessageInserted InsertAgent(InsertAgentMessage insert)
    {
        var body = _box.EncryptRecord(insert.Body, AgentAad(insert.SenderIdentity, insert.RecipientIdentity, insert.Id));
        var seq = Db.InsertAgentMessage(insert.SenderSessionId, insert.SenderIdentity, insert.RecipientIdentity, insert.Id, insert.At, body);
        return new AgentMessageInserted(insert.RecipientIdentity, seq);
    }

    private AgentMessageClaimed ClaimAgent(ClaimNextAgentMessage claim)
    {
        var claimId = _random.NewUuid();
        var nowMs = claim.At.ToUnixTimeMilliseconds();
        if (Db.ClaimAgentMessage(claim.Identity, claim.SessionId, claimId, nowMs, nowMs - _claimLeaseMs) is not { } row)
            return new AgentMessageClaimed(claim.Identity, null);
        string body;
        try
        {
            body = _box.DecryptText(row.Ciphertext, row.Nonce, row.Tag, AgentAad(row.SenderIdentity, row.RecipientIdentity, row.Id));
        }
        catch (EnvelopeException ex)
        {
            Db.DropAgentMessageRow(row.Id, nowMs);
            _warn?.Invoke($"dg daemon: dropped agent_messages row {row.Id} from the queue — its body did not decrypt: {ex.Message}");
            return new AgentMessageClaimed(claim.Identity, null);
        }
        return new AgentMessageClaimed(
            claim.Identity,
            new ClaimedAgentMessage(claimId, row.Seq, row.Id, row.SenderIdentity, row.RecipientIdentity, body, row.CreatedAt)
        );
    }

    private void SaveManifest(SaveCommandManifest save)
    {
        var commands = _box.EncryptBytes(JsJson.Stringify(save.Commands), AadFor(ManifestDomain, save.SessionId, save.SessionId));
        var buffer = new ArrayBufferWriter<byte>(64);
        var writer = new JsJsonWriter(buffer);
        writer.BeginArray();
        foreach (var name in save.Subagents)
            writer.String(name);
        writer.EndArray();
        var subagents = _box.EncryptBytes(buffer.WrittenSpan, AadFor(SubagentDomain, save.SessionId, save.SessionId));
        Db.SaveCommandManifest(save.SessionId, save.At, commands, subagents);
    }

    private CommandManifestRead ReadManifest(string sessionId)
    {
        if (Db.ReadCommandManifest(sessionId) is not { } row)
            return new CommandManifestRead(sessionId, null, null);
        var commands = JsJson.Parse(_box.Decrypt(row.Commands.Ciphertext, row.Commands.Nonce, row.Commands.Tag, AadFor(ManifestDomain, sessionId, sessionId)));
        return new CommandManifestRead(sessionId, commands, Subagents(sessionId, row.Subagents));
    }

    private List<string>? ReadSubagents(string sessionId) =>
        Db.ReadSubagentNames(sessionId) is { } envelope ? Subagents(sessionId, envelope) : null;

    private List<string> Subagents(string sessionId, Envelope envelope)
    {
        var names = JsJson.Parse(_box.Decrypt(envelope.Ciphertext, envelope.Nonce, envelope.Tag, AadFor(SubagentDomain, sessionId, sessionId)));
        var subagents = new List<string>(names.Items.Count);
        foreach (var name in names.Items)
            subagents.Add(name.AsString());
        return subagents;
    }

    private MessageClaimed Claim(ClaimNext claim)
    {
        var claimId = _random.NewUuid();
        var nowMs = claim.At.ToUnixTimeMilliseconds();
        if (Db.ClaimMessage(claim.SessionId, claimId, nowMs, nowMs - _claimLeaseMs) is not { } row)
            return new MessageClaimed(claim.SessionId, null);
        string body;
        try
        {
            body = DecryptBody(row, claim.SessionId);
        }
        catch (EnvelopeException ex)
        {
            Db.DropMessageRow(row.Id, nowMs);
            _warn?.Invoke($"dg daemon: dropped messages row {row.Id} from the queue — its body did not decrypt: {ex.Message}");
            return new MessageClaimed(claim.SessionId, null);
        }
        return new MessageClaimed(
            claim.SessionId,
            new ClaimedMessage(claimId, row.Seq, row.Id, claim.SessionId, row.Role, body, row.CreatedAt, row.AttachmentId, row.SubagentName)
        );
    }

    private string DecryptBody(RawMessageRow row, string sessionId) =>
        _box.DecryptText(row.Ciphertext, row.Nonce, row.Tag, AadFor(MessageDomain, sessionId, row.Id));

    private PeekedMessage Peeked(RawMessageRow row, string sessionId) =>
        new(row.Seq, row.Id, row.Role, DecryptBody(row, sessionId), row.CreatedAt, row.AttachmentId, row.SubagentName);

    private List<PeekedMessage> Peek(string sessionId, string sql, params ReadOnlySpan<(string Name, object? Value)> args)
    {
        var rows = Db.ReadMessages(sql, args);
        var messages = new List<PeekedMessage>(rows.Count);
        foreach (var row in rows)
            messages.Add(Peeked(row, sessionId));
        return messages;
    }

    private List<PeekedMessage> PeekTailRows(PeekTail tail)
    {
        var messages = Peek(tail.SessionId, MessageSql.PeekTail, [("$sessionId", tail.SessionId), ("$limit", (long)tail.Limit)]);
        messages.Reverse();
        return messages;
    }

    private List<PeekedMessage> History(PeekTailForHistory history)
    {
        var newestFirst = new List<PeekedMessage>();
        var used = (long)history.OverheadBytes;
        long? cursor = null;
        var scanned = 0;
        var cost = new ArrayBufferWriter<byte>(512);
        while (scanned < history.MaxRows)
        {
            var batchLimit = Math.Min(StoreLimits.HistoryTailBatchRows, history.MaxRows - scanned);
            var rows = cursor is { } before
                ? Db.ReadMessages(MessageSql.PeekBefore, ("$sessionId", history.SessionId), ("$before", before), ("$limit", (long)batchLimit))
                : Db.ReadMessages(MessageSql.PeekTail, ("$sessionId", history.SessionId), ("$limit", (long)batchLimit));
            if (rows.Count == 0)
                break;
            foreach (var row in rows)
            {
                scanned++;
                var message = Peeked(row, history.SessionId);
                var itemCost = HistoryItemCost(message, cost);
                if (used + itemCost > StoreLimits.HistoryPayloadBytes)
                {
                    newestFirst.Reverse();
                    return newestFirst;
                }
                used += itemCost;
                newestFirst.Add(message);
            }
            cursor = rows[^1].Seq;
            if (rows.Count < batchLimit)
                break;
        }
        newestFirst.Reverse();
        return newestFirst;
    }

    private static long HistoryItemCost(PeekedMessage message, ArrayBufferWriter<byte> scratch)
    {
        scratch.Clear();
        var writer = new JsJsonWriter(scratch);
        writer.BeginObject();
        writer.PropertyName("seq");
        writer.Number(message.Seq);
        writer.PropertyName("id");
        writer.String(message.Id);
        writer.PropertyName("role");
        writer.String(message.Role);
        writer.PropertyName("body");
        writer.String(message.Body);
        writer.PropertyName("createdAt");
        writer.String(message.CreatedAt);
        if (message.AttachmentId is { } attachment)
        {
            writer.PropertyName("attachmentId");
            writer.String(attachment);
        }
        if (message.SubagentName is { } subagent)
        {
            writer.PropertyName("subagentName");
            writer.String(subagent);
        }
        writer.EndObject();
        return ChatFormat.HistoryItemCost(scratch.WrittenCount);
    }

    private StatusEventInserted InsertStatus(InsertStatusEvent status)
    {
        var seq = Db.InsertStatusEvent(
            status.SessionId,
            status.At,
            row => _box.EncryptRecord(status.State, AadFor(StatusDomain, status.SessionId, row.ToString(CultureInfo.InvariantCulture)))
        );
        return new StatusEventInserted(status.SessionId, seq);
    }

    private List<StatusEvent> PeekStatus(string sessionId)
    {
        var events = new List<StatusEvent>();
        foreach (var row in Db.ReadStatusEvents(sessionId))
        {
            var state = _box.DecryptText(row.Ciphertext, row.Nonce, row.Tag, AadFor(StatusDomain, sessionId, row.Seq.ToString(CultureInfo.InvariantCulture)));
            events.Add(new StatusEvent(row.Seq, state, row.CreatedAt));
        }
        return events;
    }
}

using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Assets;
using Dg.Daemon.Credentials;
using Dg.Daemon.Http;
using Dg.Daemon.Relay;
using Dg.Daemon.Runtime;
using Dg.Daemon.Sessions;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Sockets;

public static partial class SocketsReducer
{
    private static ReduceResult Frame(DaemonState state, SocketFrameReceived received, MessageFacts facts)
    {
        if (state.Sockets.Get(received.SocketId) is not { } record)
            return Unchanged(state);
        var work = new Work(state, facts);
        Parse(work, record, received.Payload, received.WireLength);
        return work.Done();
    }

    private static void Parse(Work work, ConnectionRecord record, ReadOnlyMemory<byte> payload, int wireLength)
    {
        var id = record.SocketId;
        if (wireLength > ChatFormat.MaxPayloadBytes)
        {
            if (work.Relay(turn => RelayReducer.Oversized(turn, record, payload.Span)))
                return;
            work.Send(
                id,
                SocketFrames.Error(
                    SocketLimits.TransportErrorSessionId,
                    $"payload of {wireLength} bytes exceeds CHAT_MAX_PAYLOAD_BYTES ({ChatFormat.MaxPayloadBytes})"
                )
            );
            work.NoteInvalid(id);
            return;
        }
        if (FastRelayResult(work, record, payload))
            return;
        if (!JsJson.TryParse(payload.Span, out var parsed) || parsed is null)
        {
            work.NoteInvalid(id);
            return;
        }
        if (ConnectFrame.IsConnectHandshake(parsed))
        {
            work.Raise(new HandshakeReceived(id, ConnectFrame.Read(parsed)));
            return;
        }
        if (record.LocalPage && TypeOf(parsed) is "page-hidden" or "page-visible")
        {
            work.Sockets = work.Sockets.Put(record with { PageHidden = TypeOf(parsed) == "page-hidden" });
            return;
        }
        if (ChatFormat.IsLinkFrame(parsed))
        {
            Link(work, record, parsed);
            return;
        }
        if (
            parsed is { Kind: JsKind.Object }
            && RelayRoutes.Find(TypeOf(parsed)) is { Role: RelayRole.CliRequest or RelayRole.CliCancel } route
            && RelayCliFrame(work, record, route, parsed, payload)
        )
            return;
        if (parsed is { Kind: JsKind.Object } && TypeOf(parsed) == CredentialsFormat.RequestType)
        {
            CredentialsFrame(work, record, parsed);
            return;
        }
        if (CliFrames.Read(parsed) is { } cli)
        {
            CliFrame(work, record, cli);
            return;
        }
        var rawSessionId = RawSessionId(parsed);
        var validated = ChatFrame.Validate(parsed);
        if (!validated.IsOk)
        {
            if (work.Relay(turn => RelayReducer.Rejected(turn, record, RelayRaw.Of(parsed), payload.Span, validated.Error!)))
                return;
            work.Send(id, SocketFrames.Error(rawSessionId, validated.Error!));
            work.NoteInvalid(id);
            return;
        }
        var frame = validated.Value;
        if (frame.ProtocolVersion != ChatFormat.ProtocolVersion)
        {
            work.Send(
                id,
                SocketFrames.Error(
                    frame.SessionId,
                    $"protocol version mismatch: daemon expects {ChatFormat.ProtocolVersion}, frame declared {JsNumberText.Of(frame.ProtocolVersion)}"
                )
            );
            work.NoteInvalid(id);
            return;
        }
        if (ChatFormat.AuthorizeFrame(frame.Type, frame.SessionId, frame.Token, record.Find(frame.SessionId)) is { } denied)
        {
            work.Send(id, SocketFrames.Error(frame.SessionId, denied));
            work.NoteInvalid(id);
            return;
        }
        Dispatch(work, record, frame);
    }

    private static bool FastRelayResult(Work work, ConnectionRecord record, ReadOnlyMemory<byte> payload)
    {
        if (payload.Span.IndexOf("-browser-result"u8) < 0)
            return false;
        var raw = RelayRaw.Scan(payload.Span);
        if (RelayInbound.Fast(raw, payload.Span, payload) is not { } answer)
            return false;
        if (ChatFormat.AuthorizeFrame(raw.Type!, answer.SessionId, raw.Token, record.Find(answer.SessionId)) is not null)
            return false;
        work.BeginTouch(record.SocketId, answer.SessionId);
        work.Relay(turn => RelayReducer.Result(turn, record, answer));
        return true;
    }

    private static bool RelayCliFrame(Work work, ConnectionRecord record, RelayRoute route, JsValue parsed, ReadOnlyMemory<byte> payload)
    {
        var id = record.SocketId;
        RelayCliRequest? request = null;
        string? cancel = null;
        if (route.Role == RelayRole.CliRequest)
        {
            var validated = RelayCli.Request(route.Feature, parsed, payload);
            if (!validated.IsOk)
            {
                if (record.Kind != SocketKind.Cli)
                    return false;
                var sessionId = record.Capabilities.Count > 0 ? record.Capabilities[0].SessionId : SocketLimits.TransportErrorSessionId;
                work.Relay(turn => RelayReducer.Refuse(turn, route.Feature, id, sessionId, RelayCli.RequestIdOf(parsed), RelayCli.Cut(validated.Error!)));
                work.NoteInvalid(id);
                return true;
            }
            request = validated.Value;
        }
        else
        {
            var validated = RelayCli.Cancel(parsed, payload);
            if (!validated.IsOk)
                return false;
            cancel = validated.Value;
        }
        if (record.Kind != SocketKind.Cli)
        {
            work.Send(id, SocketFrames.Error(SocketLimits.TransportErrorSessionId, "cli-* frames are accepted only on /cli"));
            work.NoteInvalid(id);
            return true;
        }
        if (record.Capabilities.Count == 0)
        {
            work.Send(id, SocketFrames.Error(SocketLimits.TransportErrorSessionId, "cli frame requires /cli"));
            work.NoteInvalid(id);
            return true;
        }
        var owner = record.Capabilities[0].SessionId;
        work.BeginTouch(id, owner);
        work.Relay(turn =>
        {
            if (request is not null)
                RelayReducer.Request(turn, id, owner, request);
            else
                RelayReducer.Cancel(turn, id, owner, cancel!);
        });
        return true;
    }

    private static void CredentialsFrame(Work work, ConnectionRecord record, JsValue parsed)
    {
        var validated = CredentialsFormat.ValidateCliRequest(parsed);
        if (validated.IsOk)
        {
            work.Raise(new CredentialsRequested(record.SocketId, validated.Value));
            return;
        }
        var requestId =
            parsed.TryGetProperty("requestId", out var id) && id is { Kind: JsKind.String } && id.AsString().Length <= CredentialsReplies.RequestIdMaxChars
                ? id.AsString()
                : "invalid-request";
        var error = validated.Error!;
        work.Send(
            record.SocketId,
            CredentialsReplies.Error(CredentialsReplies.SessionIdOf(record), requestId, error.Length > CredentialsReplies.ErrorMaxChars ? error[..CredentialsReplies.ErrorMaxChars] : error)
        );
        work.NoteInvalid(record.SocketId);
    }

    private static string RawSessionId(JsValue parsed) =>
        parsed is { Kind: JsKind.Object }
        && parsed.TryGetProperty("sessionId", out var value)
        && value is { Kind: JsKind.String }
        && value.AsString().Length > 0
            ? value.AsString()
            : SocketLimits.TransportErrorSessionId;

    private static string? TypeOf(JsValue parsed) =>
        parsed.TryGetProperty("type", out var type) && type is { Kind: JsKind.String } ? type.AsString() : null;

    private static void Link(Work work, ConnectionRecord record, JsValue parsed)
    {
        var link = ChatFormat.ValidateLinkFrame(parsed);
        if (!link.IsOk)
        {
            work.Send(record.SocketId, SocketFrames.Error(SocketLimits.TransportErrorSessionId, link.Error!));
            work.NoteInvalid(record.SocketId);
            return;
        }
        if (!Fanout.IsExtensionPeer(record, work.Facts.PinnedOrigin))
            return;
        work.Raise(new ActivityNoted());
        if (link.Value != "link-ready")
            return;
        var identity = work.State.Identity;
        foreach (var session in work.State.Sessions.Active())
            work.Send(record.SocketId, SocketFrames.SessionAdopt(session, identity.Port, identity.DaemonId));
    }

    private static ReduceResult Handshake(DaemonState state, HandshakeReceived received, MessageFacts facts)
    {
        if (state.Sockets.Get(received.SocketId) is not { } record)
            return Unchanged(state);
        var work = new Work(state, default);
        var handshake = received.Handshake;
        var id = record.SocketId;
        if (handshake.ProtocolVersion != ChatFormat.ProtocolVersion)
        {
            work.Send(
                id,
                SocketFrames.Error(
                    handshake.SessionId,
                    $"protocol version mismatch: daemon expects {ChatFormat.ProtocolVersion}, frame declared {JsNumberText.Of(handshake.ProtocolVersion)}"
                )
            );
            work.NoteInvalid(id);
            return work.Done();
        }
        if (!IsValid(state.Sessions, handshake.SessionId, handshake.Token.Reveal()))
        {
            work.Send(
                id,
                SocketFrames.Error(
                    handshake.SessionId,
                    "connect handshake presented an invalid or closed session capability",
                    "invalid-session"
                )
            );
            work.NoteInvalid(id);
            return work.Done();
        }
        var linked = record.WithCapability(handshake.SessionId, handshake.Token);
        if (!string.IsNullOrEmpty(handshake.ExtensionVersion))
            linked = linked with { ExtensionVersion = handshake.ExtensionVersion };
        if (handshake.PwExtVerbs is not null)
            linked = linked with { PwExtVerbs = handshake.PwExtVerbs };
        var firstPin = facts.PinnedOrigin is null && record is { Kind: SocketKind.Ws, LocalPage: false, Origin: { } };
        var extension = Fanout.IsExtensionPeer(linked, facts.PinnedOrigin ?? (firstPin ? record.Origin : null));
        PhiSitesRead? phiSites = extension ? facts.PwPhiSites : null;
        if (phiSites is { } sent)
            linked = linked with { PhiSitesSent = SocketFrames.PhiSitesKey(sent) };
        work.Update(linked);
        work.Raise(new ActivityNoted());
        if (record is { Kind: SocketKind.Ws, LocalPage: false, Origin: { } origin })
            work.Effects.Add(new PinOrigin(origin, id));
        work.Send(id, SocketFrames.SessionList(handshake.SessionId, state.Sessions));
        if (phiSites is { } list)
            work.Send(id, SocketFrames.PhiSites(handshake.SessionId, list));
        if (Fanout.IsExtensionPeer(linked, facts.PinnedOrigin))
        {
            var (sockets, taken) = work.Sockets.TakeLinks(link => link.SessionId == handshake.SessionId);
            work.Sockets = sockets;
            work.Effects.AddRange(AnswerLinks(work.State, taken, linked: true));
        }
        return work.Done();
    }

    private static void ResendPhiSites(Work work, ConnectionRecord record, string sessionId)
    {
        if (!Fanout.IsExtensionPeer(record, work.Facts.PinnedOrigin) || work.Facts.PwPhiSites is not { } read)
            return;
        var key = SocketFrames.PhiSitesKey(read);
        if (key == record.PhiSitesSent)
            return;
        work.Update(record with { PhiSitesSent = key });
        work.Send(record.SocketId, SocketFrames.PhiSites(sessionId, read));
    }

    private static bool IsValid(SessionsState sessions, string sessionId, string token) =>
        sessions.Get(sessionId) is { State: SessionState.Active } record && TokenEquality.Equal(record.Token.Reveal(), token);

    private static void Dispatch(Work work, ConnectionRecord record, ValidatedFrame frame)
    {
        if (frame.Type == "keepalive")
        {
            work.Raise(new ActivityNoted());
            ResendPhiSites(work, record, frame.SessionId);
            return;
        }
        var id = record.SocketId;
        work.BeginTouch(id, frame.SessionId);
        switch (RelayRoutes.Find(frame.Type))
        {
            case { Role: RelayRole.BrowserResult } result:
                work.Relay(turn => RelayReducer.Result(turn, record, RelayAnswer.FromTree(result.Feature, frame)));
                return;
            case { Role: RelayRole.BrowserProgress } progress:
                work.Relay(turn =>
                    RelayReducer.Progress(turn, record, progress.Feature, frame.SessionId, frame.Member("requestId")!.AsString(), frame.Member("status")!.AsString())
                );
                return;
        }
        switch (frame.Type)
        {
            case "user-message":
                UserMessage(work, id, frame);
                break;
            case "session-create":
                Create(work, record, frame);
                break;
            case "session-close":
                CloseRequested(work, record, frame);
                break;
            case "session-disconnect":
                Disconnect(work, record, frame);
                break;
            case "history-request":
                work.Sockets = work.Sockets.WithPending(new PendingOp(id, PendingKind.History, frame.SessionId, null));
                work.Effects.Add(
                    new PeekTailForHistory(
                        frame.SessionId,
                        SocketFrames.HistoryOverheadBytes(frame.SessionId),
                        SocketLimits.HistoryTailRowLimit
                    )
                );
                break;
            case "config-get" or "config-set":
                Config(work, record, frame);
                break;
            case "pw-ext-credential-store" or "pw-ext-credential-read":
                PwExtCredential(work, record, frame);
                break;
            case PwExtRelay.StopType:
                work.Relay(turn => RelayReducer.Stop(turn, record, frame.SessionId));
                break;
            case "command-invocation":
                work.Raise(new Dg.Daemon.Dispatch.CommandInvocationRequested(id, frame.SessionId, frame.Member("commandLabel")!.AsString(), frame.Member("params")!));
                break;
            case "overwatch-open-result":
                OpenResult(work, record, frame);
                break;
            default:
                work.Send(id, SocketFrames.Error(frame.SessionId, $"frame type \"{frame.Type}\" is not actionable inbound"));
                break;
        }
    }

    private static void OpenResult(Work work, ConnectionRecord record, ValidatedFrame frame)
    {
        if (!Fanout.IsExtensionPeer(record, work.Facts.PinnedOrigin))
        {
            work.Send(record.SocketId, SocketFrames.Error(frame.SessionId, Dg.Daemon.Overwatch.OverwatchReducer.NotExtension));
            return;
        }
        work.Raise(
            new Dg.Daemon.Overwatch.OverwatchOpenAnswered(
                record.SocketId,
                frame.Member("requestId")!.AsString(),
                frame.Member("ok") is { Kind: JsKind.Boolean } ok && ok.AsBoolean(),
                frame.Member("error") is { Kind: JsKind.String } error ? error.AsString() : null
            )
        );
    }

    private static void PwExtCredential(Work work, ConnectionRecord record, ValidatedFrame frame)
    {
        var id = record.SocketId;
        var store = frame.Type == "pw-ext-credential-store";
        var requestId = frame.Member("requestId")!.AsString();
        if (!Fanout.IsExtensionPeer(record, work.Facts.PinnedOrigin))
        {
            work.Send(
                id,
                store
                    ? PwExtReplies.StoreRefused(frame.SessionId, requestId, PwExtReplies.StoreNotExtension)
                    : PwExtReplies.ReadFailed(frame.SessionId, requestId, PwExtReplies.ReadNotExtension)
            );
            return;
        }
        if (work.State.Sessions.Get(frame.SessionId) is not { State: SessionState.Active })
        {
            work.Send(
                id,
                store
                    ? PwExtReplies.StoreRefused(frame.SessionId, requestId, PwExtReplies.StoreNotActive)
                    : PwExtReplies.ReadFailed(frame.SessionId, requestId, PwExtReplies.ReadNotActive)
            );
            return;
        }
        var site = frame.Member("site")!.AsString();
        var name = frame.Member("name")!.AsString();
        if (store)
            work.Raise(new PwExtStoreRequested(id, frame.SessionId, requestId, site, name, new Secret(frame.Member("value")!.AsString()), frame.Member("meta")!));
        else
            work.Raise(new PwExtReadRequested(id, frame.SessionId, requestId, site, name, frame.Member("check") is { Kind: JsKind.Boolean } check && check.AsBoolean()));
    }

    private static void UserMessage(Work work, long id, ValidatedFrame frame)
    {
        var body = frame.Member("body")!.AsString();
        var messageId = frame.Member("messageId")!.AsString();
        var bytes = Encoding.UTF8.GetByteCount(body);
        if (bytes > ChatFormat.MaxMessageBodyBytes)
        {
            work.Send(
                id,
                SocketFrames.Error(
                    frame.SessionId,
                    $"user-message body of {bytes} bytes exceeds CHAT_MAX_MESSAGE_BODY_BYTES ({ChatFormat.MaxMessageBodyBytes})"
                )
            );
            return;
        }
        work.Sockets = work.Sockets.WithoutNoticed(frame.SessionId).WithPending(new PendingOp(id, PendingKind.Ack, frame.SessionId, messageId));
        work.Effects.Add(new ReadSubagentNames(frame.SessionId, messageId, body, work.Facts.Now));
    }

    private static void CloseRequested(Work work, ConnectionRecord record, ValidatedFrame frame)
    {
        if (work.State.Sessions.Get(frame.SessionId) is not { State: SessionState.Active })
        {
            work.Send(record.SocketId, SocketFrames.Error(frame.SessionId, "session is already closed or unknown"));
            return;
        }
        work.Raise(new CloseSession(frame.SessionId, record.Kind == SocketKind.Cli ? CloseReason.Cli : CloseReason.Canvas));
    }

    private static void Disconnect(Work work, ConnectionRecord record, ValidatedFrame frame)
    {
        if (record.Kind != SocketKind.Ws)
        {
            work.Send(
                record.SocketId,
                SocketFrames.Error(frame.SessionId, "session-disconnect is accepted only on the extension socket")
            );
            return;
        }
        work.Update(record.WithoutCapability(frame.SessionId));
        work.Send(record.SocketId, SocketFrames.SessionDisconnected(frame.SessionId));
    }

    private static void Config(Work work, ConnectionRecord record, ValidatedFrame frame)
    {
        var key = frame.Member("key")!.AsString();
        var isSet = frame.Type == "config-set";
        var value = isSet && frame.Member("value") is { Kind: JsKind.String } text ? text.AsString() : "";
        string? error = null;
        if (isSet && !Fanout.IsExtensionPeer(record, work.Facts.PinnedOrigin))
            error = "config-set is accepted only on the extension socket";
        else if (key != AssetDirectory.ConfigKey)
            error = $"unknown config key \"{key}\"";
        else if (isSet && value.Length == 0)
            error = $"{AssetDirectory.ConfigKey} value must be a non-empty string";
        if (error is not null)
            work.Send(record.SocketId, SocketFrames.ConfigError(frame.SessionId, key, error));
        else
            work.Effects.Add(
                isSet
                    ? new SetAssetDirectory(record.SocketId, frame.SessionId, value)
                    : new ReadAssetDirectory(record.SocketId, frame.SessionId)
            );
    }

    private static ReduceResult SubagentsRead(DaemonState state, SubagentNamesRead read) =>
        new(
            state,
            [
                new InsertMessage(read.Read.SessionId, read.Read.MessageId, "user", read.Read.Body, read.Read.At)
                {
                    SubagentName = SubagentMention.Resolve(read.Read.Body, read.Names ?? []),
                },
            ]
        );

    private static ReduceResult Inserted(DaemonState state, MessageInserted inserted)
    {
        var (sockets, op) = state.Sockets.TakePending(PendingKind.Ack, inserted.SessionId);
        if (op is null)
            return new ReduceResult(state, [new Raise(new MessageStored())]);
        return new ReduceResult(
            state with { Sockets = sockets },
            [new Raise(new MessageStored()), new SendFrame(op.SocketId, SocketFrames.Ack(op.SessionId, op.MessageId!))]
        );
    }

    private static ReduceResult Peeked(DaemonState state, MessagesPeeked peeked)
    {
        var (sockets, op) = state.Sockets.TakePending(PendingKind.History, peeked.SessionId);
        if (op is null)
            return Unchanged(state);
        return new ReduceResult(
            state with { Sockets = sockets },
            [new SendFrame(op.SocketId, SocketFrames.HistoryResponse(op.SessionId, peeked.Messages))]
        );
    }

    private static ReduceResult Failed(DaemonState state, EffectFailed failed)
    {
        switch (failed.Effect)
        {
            case PinOrigin pin:
                return new ReduceResult(
                    state,
                    [new CloseSocket(pin.SocketId, SocketLimits.InternalErrorCloseCode, SocketLimits.InternalErrorReason)]
                );
            case InsertMessage insert when state.Sockets.TakePending(PendingKind.Ack, insert.SessionId, insert.Id) is { Found: not null } taken:
                return Abort(state, taken);
            case ReadSubagentNames read when state.Sockets.TakePending(PendingKind.Ack, read.SessionId, read.MessageId) is { Found: not null } taken:
                return Abort(state, taken);
            case PeekTailForHistory peek:
                return Abort(state, state.Sockets.TakePending(PendingKind.History, peek.SessionId));
            case ResolveCwd resolve when state.Sockets.FindCreate(resolve.RequestId) is { } create:
                return CreateFailed(state, create);
            case SaveSession save when state.Sockets.Touch is { Failed: false } touch && touch.SessionId == save.Session.SessionId:
                return new ReduceResult(
                    state with
                    {
                        Relay = touch.RelayBefore is { } before && ReferenceEquals(state.Relay, touch.RelayAfter) ? before : state.Relay,
                        Sockets = state.Sockets with { Touch = touch with { Failed = true, RelayBefore = null, RelayAfter = null } },
                    },
                    [new CloseSocket(touch.SocketId, SocketLimits.InternalErrorCloseCode, SocketLimits.InternalErrorReason)]
                );
            case SaveSession save when state.Sockets.FindCreateOf(save.Session.SessionId) is { } create:
                return CreateFailed(state, create);
            case InsertMessage or InsertStatusEvent or InsertAgentMessage or ClaimNext or ClaimNextAgentMessage or AckMessage or AckAgentMessage or SaveCommandManifest or LookupExecutables:
                return CliFailed(state);
            default:
                return Unchanged(state);
        }
    }

    private static ReduceResult Abort(DaemonState state, (SocketsState State, PendingOp? Found) taken) =>
        taken.Found is { } op
            ? new ReduceResult(
                state with { Sockets = taken.State },
                [new CloseSocket(op.SocketId, SocketLimits.InternalErrorCloseCode, SocketLimits.InternalErrorReason)]
            )
            : Unchanged(state);

    private sealed class Work(DaemonState state, MessageFacts facts)
    {
        public DaemonState State { get; private set; } = state;

        public MessageFacts Facts => facts;

        public List<IDaemonEffect> Effects { get; } = [];

        public SocketsState Sockets
        {
            get => State.Sockets;
            set => State = State with { Sockets = value };
        }

        public void Send(long socketId, byte[] payload) => Effects.Add(new SendFrame(socketId, payload));

        public void Raise(IDaemonMessage message) => Effects.Add(new Dg.Daemon.State.Raise(message));

        public bool Relay(Func<RelayTurn, bool> step)
        {
            var turn = new RelayTurn(State, facts, Effects);
            var taken = step(turn);
            State = turn.State;
            return taken;
        }

        public void Relay(Action<RelayTurn> step) =>
            Relay(turn =>
            {
                step(turn);
                return true;
            });

        public void Update(ConnectionRecord record) => Sockets = Sockets.Put(record);

        public void NoteInvalid(long socketId)
        {
            if (Sockets.Get(socketId) is not { } record)
                return;
            var counted = record with { InvalidFrames = record.InvalidFrames + 1 };
            Update(counted);
            if (counted.InvalidFrames > SocketLimits.InvalidFrameBudget)
                Effects.Add(new CloseSocket(socketId, SocketLimits.BudgetCloseCode, SocketLimits.BudgetReason));
        }

        private int _guardFrom = -1;

        public void BeginTouch(long socketId, string sessionId)
        {
            Sockets = Sockets with { Touch = new FrameTouch(socketId, sessionId) { RelayBefore = State.Relay } };
            Raise(new SessionTouched(sessionId));
            _guardFrom = Effects.Count;
        }

        public ReduceResult Done()
        {
            if (_guardFrom < 0)
                return new ReduceResult(State, Effects);
            for (var i = _guardFrom; i < Effects.Count; i++)
                Effects[i] = new AfterTouch(Effects[i]);
            if (Sockets.Touch is { } touch)
                Sockets = Sockets with { Touch = touch with { RelayAfter = State.Relay } };
            Raise(new TouchSettled());
            return new ReduceResult(State, Effects);
        }
    }
}

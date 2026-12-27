using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Http;
using Dg.Daemon.Runtime;
using Dg.Daemon.Sessions;
using Dg.Daemon.Sockets;
using Dg.Daemon.State;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Relay;

/// <summary>One relay step over the daemon state; the socket dispatch shares its effect list so the relay effects keep their place in the turn.</summary>
public sealed class RelayTurn(DaemonState state, MessageFacts facts, List<IDaemonEffect> effects)
{
    public DaemonState State { get; set; } = state;

    public MessageFacts Facts => facts;

    public List<IDaemonEffect> Effects => effects;

    public RelayState Relay
    {
        get => State.Relay;
        set => State = State with { Relay = value };
    }

    public void Send(long socketId, byte[] payload) => Effects.Add(new SendFrame(socketId, payload));
}

public static class RelayReducer
{
    public const string TimeoutFallback = "The relay request timed out.";
    public const string PrepareFallback = "The relay could not prepare the request.";

    public static bool Handles(IDaemonMessage message) =>
        message
            is SocketClosed
                or SendFailed
                or InboxStoreAnswered
                or EffectFailed { Effect: InboxStoreCall }
        || message is TimerFired timer && timer.Key.StartsWith(RelayKeys.TimerPrefix, StringComparison.Ordinal);

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts)
    {
        var turn = new RelayTurn(state, facts, []);
        switch (message)
        {
            case SocketClosed closed:
                SocketGone(turn, closed.SocketId);
                break;
            case SendFailed failed when turn.Relay.FindByKey(failed.Key) is { } entry:
                Settle(turn, entry, new RelayOutcome(RelayOutcomeKind.Error), Failure(entry, RelayFeatureSpec.Of(entry.Feature).Strings.SendFailed));
                break;
            case TimerFired fired when turn.Relay.FindByTimer(fired.Key) is { } entry:
                TimedOut(turn, entry);
                break;
            case InboxStoreAnswered answered:
                InboxAnswered(turn, answered);
                break;
            case EffectFailed { Effect: InboxStoreCall call }:
                turn.Send(call.Requester, RelayFrames.CliFailure(InboxFormat.CliResultType, call.SessionId, call.RequestId, InboxRelay.StorageFailed));
                break;
        }
        return new ReduceResult(turn.State, turn.Effects);
    }

    public static void Refuse(RelayTurn turn, RelayFeatureId feature, long requester, string sessionId, string requestId, string error)
    {
        ArgumentNullException.ThrowIfNull(turn);
        turn.Send(requester, RelayFrames.CliFailure(RelayFeatureSpec.Of(feature).CliResultType, sessionId, requestId, error));
    }

    public static void Request(RelayTurn turn, long requester, string sessionId, RelayCliRequest cli)
    {
        ArgumentNullException.ThrowIfNull(turn);
        ArgumentNullException.ThrowIfNull(cli);
        if (cli.Inbox is { Operation: not "browser" } inbox)
        {
            InboxStore(turn, requester, sessionId, inbox);
            return;
        }
        var feature = cli.Feature;
        var spec = RelayFeatureSpec.Of(feature);
        var requestId = cli.RequestId;
        if (Prepare(turn, requester, sessionId, cli) is { } prepared)
            cli = prepared;
        else
            return;
        var timeoutMs = feature switch
        {
            RelayFeatureId.PwExt => PwExtRelay.TimeoutMs(cli.Facts),
            RelayFeatureId.Proto => ProtoRelay.TimeoutMs(cli.Facts),
            _ => cli.Facts.TimeoutMs ?? InboxFormat.DefaultTimeoutMs,
        };
        var state = turn.Relay.Of(feature);
        var existing = state.Find(sessionId, requestId);
        List<ConnectionRecord>? peers = null;
        foreach (var check in spec.Checks)
        {
            string? refusal = null;
            switch (check.Kind)
            {
                case RelayCheckKind.Active:
                    if (turn.State.Sessions.Get(sessionId) is not { State: SessionState.Active })
                        refusal = check.Refusal;
                    break;
                case RelayCheckKind.PendingDuplicate when existing is not null:
                    if (existing.Requester == requester)
                        return;
                    refusal = check.RefuseOtherRequester;
                    break;
                case RelayCheckKind.Replay:
                    if (state.IsUsed(sessionId, requestId))
                        refusal = check.Refusal;
                    break;
                case RelayCheckKind.Cap:
                    if (AtCap(check.Of, spec.Caps, state, sessionId, requester))
                        refusal = check.Refusal;
                    break;
                case RelayCheckKind.Peers:
                    peers ??= Peers(turn, sessionId);
                    if (peers.Count != 1)
                        refusal = peers.Count > 0 ? check.Multiple : NoPeer(feature, sessionId);
                    break;
                case RelayCheckKind.Burn:
                    state = state.Burn(sessionId, requestId);
                    turn.Relay = turn.Relay.With(feature, state);
                    break;
                case RelayCheckKind.Version:
                    peers ??= Peers(turn, sessionId);
                    if (!AcceptsVersion(feature, Single(peers)?.ExtensionVersion))
                        refusal = check.Refusal;
                    break;
                case RelayCheckKind.Supports:
                    peers ??= Peers(turn, sessionId);
                    if (!PwExtRelay.Supports(Single(peers), cli.Facts.Verb))
                        refusal = PwExtRelay.SupportRefusal(cli.Facts.Verb);
                    break;
            }
            if (refusal is not null)
            {
                RefuseSettled(turn, feature, requester, sessionId, cli.Facts, refusal);
                return;
            }
        }
        peers ??= Peers(turn, sessionId);
        var extension = Single(peers) ?? throw new InvalidOperationException($"relay {spec.Name} has no peers check");
        var key = turn.Relay.NextKey;
        var entry = new PendingRelay(feature, sessionId, requestId, requester, extension.SocketId, timeoutMs, cli.Facts) { SendKey = key };
        turn.Relay = (turn.Relay with { NextKey = key + 1 }).With(feature, turn.Relay.Of(feature) with { Pending = turn.Relay.Of(feature).Pending.Add(entry) });
        turn.Effects.Add(new StartTimer(entry.TimerKey, TimeSpan.FromMilliseconds(Math.Max(1, timeoutMs))));
        turn.Effects.Add(new SendFrame(extension.SocketId, BrowserRequest(cli, sessionId, timeoutMs, extension)) { CompletionKey = key });
    }

    public static void Cancel(RelayTurn turn, long requester, string sessionId, string requestId)
    {
        ArgumentNullException.ThrowIfNull(turn);
        var spec = RelayFeatureSpec.Of(RelayFeatureId.PwExt);
        if (spec.Strings.Canceled is null || turn.Relay.Of(RelayFeatureId.PwExt).Find(sessionId, requestId) is not { } entry || entry.Requester != requester)
            return;
        CancelInExtension(turn, entry);
        Settle(turn, entry, new RelayOutcome(RelayOutcomeKind.Canceled), null);
    }

    public static void Result(RelayTurn turn, ConnectionRecord socket, RelayAnswer answer)
    {
        ArgumentNullException.ThrowIfNull(turn);
        ArgumentNullException.ThrowIfNull(socket);
        if (Owned(turn, socket, answer.Feature, answer.SessionId, answer.RequestId) is not { } entry)
            return;
        var spec = RelayFeatureSpec.Of(answer.Feature);
        byte[] frame;
        if (answer.Ok)
            frame = RelayFrames.CliMember(spec.CliResultType, entry.SessionId, entry.RequestId, true, answer.Feature == RelayFeatureId.Inbox ? "value" : "data", answer.Member.Span);
        else if (answer.NotReady)
            frame = RelayFrames.CliMember(spec.CliResultType, entry.SessionId, entry.RequestId, false, "notReady", answer.Member.Span);
        else
            frame = RelayFrames.CliFailure(spec.CliResultType, entry.SessionId, entry.RequestId, answer.Error ?? "");
        Settle(turn, entry, new RelayOutcome(answer.Ok ? RelayOutcomeKind.Ok : RelayOutcomeKind.Error), frame);
    }

    public static void Progress(RelayTurn turn, ConnectionRecord socket, RelayFeatureId feature, string sessionId, string requestId, string status)
    {
        ArgumentNullException.ThrowIfNull(turn);
        ArgumentNullException.ThrowIfNull(socket);
        if (Owned(turn, socket, feature, sessionId, requestId) is not { } entry)
            return;
        var state = turn.Relay.Of(feature);
        turn.Relay = turn.Relay.With(feature, state with { Pending = state.Pending.Replace(entry, entry with { LastStatus = status }) });
    }

    public static void Stop(RelayTurn turn, ConnectionRecord socket, string sessionId)
    {
        ArgumentNullException.ThrowIfNull(turn);
        ArgumentNullException.ThrowIfNull(socket);
        if (Fanout.IsExtensionPeer(socket, turn.Facts.PinnedOrigin) && turn.State.Sessions.Get(sessionId) is { State: SessionState.Active })
            turn.Relay = turn.Relay with { Revoked = turn.Relay.Revoked.Add(sessionId) };
    }

    /// <summary>The Bun settleRejected walk for a result frame that failed validation; true when a feature took the frame.</summary>
    public static bool Rejected(RelayTurn turn, ConnectionRecord socket, RelayRaw raw, ReadOnlySpan<byte> frame, string detail)
    {
        ArgumentNullException.ThrowIfNull(turn);
        foreach (var feature in RelayRoutes.Features)
        {
            if (RejectedBy(turn, feature, socket, raw, frame, detail))
                return true;
        }
        return false;
    }

    /// <summary>The Bun oversize walk; true when a feature stops the frame before the transport error.</summary>
    public static bool Oversized(RelayTurn turn, ConnectionRecord socket, ReadOnlySpan<byte> frame)
    {
        ArgumentNullException.ThrowIfNull(turn);
        ArgumentNullException.ThrowIfNull(socket);
        var raw = RelayRaw.Scan(frame);
        foreach (var feature in RelayRoutes.Features)
        {
            var strings = RelayFeatureSpec.Of(feature).Strings;
            if (strings.RejectedPrefix is null)
                continue;
            if (RejectedBy(turn, feature, socket, raw, frame, strings.OversizedReason) && strings.StopAfterOversized)
                return true;
        }
        foreach (var feature in RelayRoutes.Features)
        {
            var spec = RelayFeatureSpec.Of(feature);
            if (
                spec is { FailAllOnUnreadable: true, Strings.UnreadableFailAll: { } error }
                && (!raw.IsJson || (raw.IsObject && raw.Type == spec.BrowserResultType))
                && Fanout.IsExtensionPeer(socket, turn.Facts.PinnedOrigin)
            )
                FailAll(turn, feature, socket.SocketId, error);
        }
        return false;
    }

    private static bool RejectedBy(RelayTurn turn, RelayFeatureId feature, ConnectionRecord socket, RelayRaw raw, ReadOnlySpan<byte> frame, string? detail)
    {
        var spec = RelayFeatureSpec.Of(feature);
        if (spec.Strings.RejectedPrefix is not { } prefix || !raw.IsObject || raw.Type != spec.BrowserResultType || !Fanout.IsExtensionPeer(socket, turn.Facts.PinnedOrigin))
            return false;
        if (turn.Relay.Of(feature).Find(raw.SessionId ?? "", raw.RequestId ?? "") is not { } entry || entry.Extension != socket.SocketId)
            return false;
        if (feature == RelayFeatureId.Proto)
        {
            if (Salvage(turn, socket, frame) is { } failed)
                Settle(turn, entry, new RelayOutcome(RelayOutcomeKind.Error), Failure(entry, Cut(prefix + failed)));
            return true;
        }
        if (ChatFormat.AuthorizeFrame(spec.BrowserResultType, raw.SessionId ?? "", raw.Token, socket.Find(raw.SessionId ?? "")) is not null)
            return false;
        if (detail is null)
            return false;
        Settle(turn, entry, new RelayOutcome(RelayOutcomeKind.Error), Failure(entry, Cut(prefix + detail)));
        return true;
    }

    private static string? Salvage(RelayTurn turn, ConnectionRecord socket, ReadOnlySpan<byte> frame)
    {
        if (!JsJson.TryParse(RelayFrames.WithoutPreview(frame), out var tree))
            return "prototype result is not valid JSON";
        var validated = ChatFrame.Validate(tree);
        if (!validated.IsOk)
            return validated.Error;
        var checkedFrame = validated.Value;
        if (checkedFrame.Type != ProtoFormat.BrowserResultType)
            return "prototype result changed type";
        if (checkedFrame.ProtocolVersion != ChatFormat.ProtocolVersion)
            return $"protocol version mismatch: daemon expects {ChatFormat.ProtocolVersion}";
        if (ChatFormat.AuthorizeFrame(checkedFrame.Type, checkedFrame.SessionId, checkedFrame.Token, socket.Find(checkedFrame.SessionId)) is { } denied)
            return denied;
        Result(turn, socket, RelayAnswer.FromTree(RelayFeatureId.Proto, checkedFrame));
        return null;
    }

    private static string Cut(string text) => text.Length > RelayCli.ErrorMaxChars ? text[..RelayCli.ErrorMaxChars] : text;

    private static void FailAll(RelayTurn turn, RelayFeatureId feature, long socketId, string error)
    {
        foreach (var entry in turn.Relay.Of(feature).Pending)
        {
            if (entry.Extension == socketId && turn.Relay.Of(feature).Pending.Contains(entry))
                Settle(turn, entry, new RelayOutcome(RelayOutcomeKind.Error), Failure(entry, error));
        }
    }

    private static void SocketGone(RelayTurn turn, long socketId)
    {
        List<PendingRelay> touched = [];
        foreach (var feature in RelayRoutes.Features)
        {
            foreach (var entry in turn.Relay.Of(feature).Pending)
            {
                if (entry.Requester == socketId || entry.Extension == socketId)
                    touched.Add(entry);
            }
        }
        touched.Sort(static (left, right) => left.SendKey.CompareTo(right.SendKey));
        foreach (var entry in touched)
        {
            if (entry.Requester == socketId)
            {
                CancelInExtension(turn, entry);
                Settle(turn, entry, new RelayOutcome(RelayOutcomeKind.Disconnected, RelayPeer.Requester), null);
            }
            else
                Settle(turn, entry, new RelayOutcome(RelayOutcomeKind.Disconnected, RelayPeer.Extension), Failure(entry, RelayFeatureSpec.Of(entry.Feature).Strings.ExtensionDisconnected));
        }
    }

    /// <summary>Fails each pending request of a closed session; the socket fan-out calls it before it closes CLI sockets at shutdown.</summary>
    public static void SessionGone(RelayTurn turn, string sessionId)
    {
        ArgumentNullException.ThrowIfNull(turn);
        foreach (var feature in RelayRoutes.Features)
        {
            var state = turn.Relay.Of(feature);
            turn.Relay = turn.Relay.With(feature, state with { Used = state.Used.Remove(sessionId) });
            foreach (var entry in state.Pending)
            {
                if (string.Equals(entry.SessionId, sessionId, StringComparison.Ordinal))
                    Settle(turn, entry, new RelayOutcome(RelayOutcomeKind.Closed), Failure(entry, RelayFeatureSpec.Of(feature).Strings.SessionClosed));
            }
        }
        turn.Relay = turn.Relay with { Revoked = turn.Relay.Revoked.Remove(sessionId) };
    }

    private static void TimedOut(RelayTurn turn, PendingRelay entry)
    {
        CancelInExtension(turn, entry);
        Settle(turn, entry, new RelayOutcome(RelayOutcomeKind.Timeout), Failure(entry, TimeoutText(turn, entry)));
    }

    private static string TimeoutText(RelayTurn turn, PendingRelay entry)
    {
        try
        {
            if (turn.Relay.Hooks?.TimeoutText is { } seam)
                return seam(entry.Feature);
            return entry.Feature switch
            {
                RelayFeatureId.PwExt => PwExtRelay.TimeoutText(entry.TimeoutMs),
                RelayFeatureId.Proto => ProtoRelay.TimeoutText(entry.Cli, entry.TimeoutMs, entry.LastStatus),
                _ => InboxRelay.Timeout,
            };
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            LogHook(turn, entry.Feature, "timeout", ex);
            return TimeoutFallback;
        }
    }

    private static RelayCliRequest? Prepare(RelayTurn turn, long requester, string sessionId, RelayCliRequest cli)
    {
        try
        {
            if (turn.Relay.Hooks?.Prepare is { } seam)
            {
                if (seam(cli.Feature) is { } error)
                {
                    RefuseSettled(turn, cli.Feature, requester, sessionId, cli.Facts, error);
                    return null;
                }
                return cli;
            }
            if (cli.Feature != RelayFeatureId.PwExt)
                return cli;
            if (turn.Relay.Revoked.Contains(sessionId))
            {
                RefuseSettled(turn, cli.Feature, requester, sessionId, cli.Facts, PwExtRelay.Stopped);
                return null;
            }
            var read = turn.Facts.PwPhiSites?.Invoke();
            if (read is { Unreadable: true })
            {
                RefuseSettled(turn, cli.Feature, requester, sessionId, cli.Facts, PwExtRelay.PhiConfigUnreadable);
                return null;
            }
            if (read is { } configured && MergedPhiSites(cli.Request.Span, configured.Sites) is { } merged)
            {
                if (merged.Count > PhiSites.Max)
                {
                    RefuseSettled(turn, cli.Feature, requester, sessionId, cli.Facts, PwExtRelay.PhiTooMany);
                    return null;
                }
                cli = cli with { PhiSites = merged };
            }
            if (cli.HasStep)
                return cli;
            var step = PwExtStep.Step(cli.Request.Span);
            return cli with { Step = step.IsOk ? step.Value : null };
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            LogHook(turn, cli.Feature, "prepare", ex);
            RefuseSettled(turn, cli.Feature, requester, sessionId, cli.Facts, PrepareFallback);
            return null;
        }
    }

    private static List<string>? MergedPhiSites(ReadOnlySpan<byte> request, IReadOnlyList<string> configured)
    {
        var merged = configured.Distinct(StringComparer.Ordinal).ToList();
        var asked = false;
        var reader = PwExtJson.Reader(request);
        reader.Read();
        while (reader.Read() && reader.TokenType == System.Text.Json.JsonTokenType.PropertyName)
        {
            var isSites = reader.ValueTextEquals("phiSites"u8);
            reader.Read();
            if (isSites && reader.TokenType == System.Text.Json.JsonTokenType.StartArray)
            {
                asked = true;
                while (reader.Read() && reader.TokenType == System.Text.Json.JsonTokenType.String)
                {
                    var site = reader.GetString()!;
                    if (!merged.Contains(site, StringComparer.Ordinal))
                        merged.Add(site);
                }
            }
            else
                reader.Skip();
        }
        return merged.Count > 0 || asked ? merged : null;
    }

    private static void RefuseSettled(RelayTurn turn, RelayFeatureId feature, long requester, string sessionId, RelayCliFacts cli, string error)
    {
        NotifySettled(turn, feature, sessionId, cli, new RelayOutcome(RelayOutcomeKind.Error));
        Refuse(turn, feature, requester, sessionId, cli.RequestId, error);
    }

    private static byte[] BrowserRequest(RelayCliRequest cli, string sessionId, double timeoutMs, ConnectionRecord extension) =>
        cli.Feature switch
        {
            RelayFeatureId.PwExt => RelayFrames.PwExtRequest(sessionId, cli.RequestId, cli.Request.Span, StepEditOf(cli, extension), cli.Step, timeoutMs, cli.PhiSites),
            RelayFeatureId.Proto => RelayFrames.ProtoRequest(sessionId, cli.RequestId, cli.Facts.Phase!, cli.Slug!, cli.Facts.MarkedUrl!, timeoutMs),
            _ => RelayFrames.InboxRequest(sessionId, cli.RequestId, cli.Request.Span),
        };

    private static StepEdit StepEditOf(RelayCliRequest cli, ConnectionRecord extension)
    {
        var understood = cli.Step is not null && PwExtRelay.Understands(extension.ExtensionVersion);
        if (understood)
            return cli.HasStep ? StepEdit.Keep : StepEdit.Insert;
        return cli.HasStep ? StepEdit.Remove : StepEdit.Keep;
    }

    private static PendingRelay? Owned(RelayTurn turn, ConnectionRecord socket, RelayFeatureId feature, string sessionId, string requestId) =>
        turn.Relay.Of(feature).Find(sessionId, requestId) is { } entry && entry.Extension == socket.SocketId && Fanout.IsExtensionPeer(socket, turn.Facts.PinnedOrigin)
            ? entry
            : null;

    private static void CancelInExtension(RelayTurn turn, PendingRelay entry)
    {
        if (RelayFeatureSpec.Of(entry.Feature).BrowserCancelType is { } type)
            turn.Send(entry.Extension, RelayFrames.BrowserCancel(type, entry.SessionId, entry.RequestId));
    }

    private static byte[] Failure(PendingRelay entry, string error) =>
        RelayFrames.CliFailure(RelayFeatureSpec.Of(entry.Feature).CliResultType, entry.SessionId, entry.RequestId, error);

    private static void Settle(RelayTurn turn, PendingRelay entry, RelayOutcome outcome, byte[]? frame)
    {
        var state = turn.Relay.Of(entry.Feature);
        if (!state.Pending.Contains(entry))
            return;
        turn.Relay = turn.Relay.With(entry.Feature, state with { Pending = state.Pending.Remove(entry) });
        turn.Effects.Add(new CancelTimer(entry.TimerKey));
        NotifySettled(turn, entry.Feature, entry.SessionId, entry.Cli, outcome);
        if (frame is not null)
            turn.Send(entry.Requester, frame);
    }

    private static void NotifySettled(RelayTurn turn, RelayFeatureId feature, string sessionId, RelayCliFacts cli, RelayOutcome outcome)
    {
        try
        {
            if (turn.Relay.Hooks?.Settled is { } seam)
            {
                seam(feature, outcome);
                return;
            }
            if (feature == RelayFeatureId.PwExt && cli is { Verb: "upload", AssetId: { Length: > 0 } assetId })
                turn.Effects.Add(new DeleteStagedAsset(sessionId, assetId, turn.Facts.Now));
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            LogHook(turn, feature, "settled", ex);
        }
    }

    private static void LogHook(RelayTurn turn, RelayFeatureId feature, string hook, Exception ex) =>
        turn.Effects.Add(new WriteLog(DaemonLogLevel.Error, $"relay {RelayRoutes.NameOf(feature)} {hook} hook threw {ex.GetType().Name}"));

    private static bool AtCap(RelayCounter of, RelayCaps caps, FeatureRelayState state, string sessionId, long requester) =>
        (of.HasFlag(RelayCounter.SessionIds) && state.UsedCount(sessionId) >= caps.SessionIds)
        || (of.HasFlag(RelayCounter.Pending) && state.Pending.Count >= caps.Pending)
        || (of.HasFlag(RelayCounter.Requester) && state.PendingOf(requester) >= caps.PerRequester);

    private static bool AcceptsVersion(RelayFeatureId feature, string? version) =>
        feature == RelayFeatureId.Inbox ? InboxRelay.AcceptsVersion(version) : PwExtRelay.AcceptsVersion(version);

    private static string NoPeer(RelayFeatureId feature, string sessionId) =>
        feature switch
        {
            RelayFeatureId.Inbox => InboxRelay.NoPeer(sessionId),
            RelayFeatureId.Proto => ProtoRelay.NoPeer(sessionId),
            _ => PwExtRelay.NoPeer(sessionId),
        };

    private static List<ConnectionRecord> Peers(RelayTurn turn, string sessionId)
    {
        List<ConnectionRecord> peers = [];
        foreach (var connection in turn.State.Sockets.Connections)
        {
            if (connection.HasCapability(sessionId) && Fanout.IsExtensionPeer(connection, turn.Facts.PinnedOrigin))
                peers.Add(connection);
        }
        return peers;
    }

    private static ConnectionRecord? Single(List<ConnectionRecord> peers) => peers.Count == 1 ? peers[0] : null;

    private static void InboxStore(RelayTurn turn, long requester, string sessionId, InboxCliRequest cli)
    {
        if (turn.State.Sessions.Get(sessionId) is not { State: SessionState.Active })
        {
            turn.Send(requester, RelayFrames.CliFailure(InboxFormat.CliResultType, sessionId, cli.RequestId, InboxRelay.Spec.Strings.ActiveRequired));
            return;
        }
        var value = cli.Operation switch
        {
            "profile-set" => new Secret(System.Text.Encoding.UTF8.GetString(JsJson.Stringify(cli.Profile!))),
            "cache-set" => cli.Cache,
            _ => null,
        };
        turn.Effects.Add(new InboxStoreCall(requester, sessionId, cli.RequestId, cli.Operation) { Name = cli.Name, Provider = cli.Provider, Value = value });
    }

    private static void InboxAnswered(RelayTurn turn, InboxStoreAnswered answered)
    {
        var call = answered.Call;
        var json = answered.Json is { } secret ? System.Text.Encoding.UTF8.GetBytes(secret.Reveal()) : "null"u8.ToArray();
        turn.Send(call.Requester, RelayFrames.CliMember(InboxFormat.CliResultType, call.SessionId, call.RequestId, true, "value", json));
    }
}

using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Core.Credentials;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Rig;

internal sealed record CliOpened(long? SocketId, DaemonResponse Answer);

internal sealed class CliRig : IDisposable
{
    public const string RefusedBrowser = "refused: /cli rejects a browser Origin";
    public const string RefusedCapability = "refused: invalid or unknown session capability";

    private readonly Dictionary<string, DateTimeOffset> _timers = new(StringComparer.Ordinal);
    private int _seen;
    private long _request = 50_000;

    public CliRig(Func<DaemonState, DaemonState>? configure = null, string? path = null, StoreHome? home = null, ManualTimeProvider? time = null)
    {
        Sockets = new SocketRig(realStore: true, configure: configure, home: home, time: time);
        Sockets.Rig.PumpPosted = true;
        Sockets.Rig.Interpreters.Add(new ExecutableLookupInterpreter(path));
    }

    public SocketRig Sockets { get; }

    public SessionRig Rig => Sockets.Rig;

    public StoreRig Store => Sockets.Store;

    public IReadOnlyDictionary<string, DateTimeOffset> Timers
    {
        get
        {
            Absorb();
            return _timers;
        }
    }

    public SessionRecord Start(string identity = "claude", string cwd = SessionRig.Cwd) => Rig.StartSession(cwd, "agent", identity);

    /// <summary>Drops the session from the registry and keeps its open /cli socket, as a Bun spec that deletes the registry record.</summary>
    public void ForgetSession(SessionRecord session) =>
        Rig.Patch(state => state with { Sessions = state.Sessions with { Records = [.. state.Sessions.Records.Where(record => record.SessionId != session.SessionId)] } });

    /// <summary>Marks the session closed and keeps its record in the registry, as a retained closed session.</summary>
    public void CloseSession(SessionRecord session) =>
        Rig.Patch(state => state with { Sessions = state.Sessions.Put(state.Sessions.Get(session.SessionId)! with { State = SessionState.Closed }) });

    public CliOpened TryOpen(string? sessionId, string? token, string? origin = null, IReadOnlyDictionary<string, string>? extra = null)
    {
        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["Host"] = Rig.Loopback,
            ["Upgrade"] = "websocket",
            ["Connection"] = "Upgrade",
            ["Sec-WebSocket-Version"] = "13",
            ["Sec-WebSocket-Key"] = "dGhlIHNhbXBsZSBub25jZQ==",
        };
        if (sessionId is not null)
            headers[CliWire.SessionIdHeader] = sessionId;
        if (origin is not null)
            headers["Origin"] = origin;
        foreach (var (name, value) in extra ?? new Dictionary<string, string>())
            headers[name] = value;
        var id = ++_request;
        var head = new DaemonRequest("GET", ChatFormat.CliPath, headers, ReadOnlyMemory<byte>.Empty)
        {
            SessionToken = token is null ? null : new Secret(token),
        };
        Rig.Send(new HttpRequestReceived(id, head));
        var answer = Rig.AnswerTo(id) ?? throw new InvalidOperationException("no answer to the /cli upgrade");
        Absorb();
        if (!answer.UpgradeToWebSocket)
            return new CliOpened(null, answer);
        var socket = Sockets.OpenCli(sessionId is not null && token is not null ? new Capability(sessionId, new Secret(token)) : null, origin);
        Absorb();
        return new CliOpened(socket, answer);
    }

    public long Open(SessionRecord session)
    {
        var opened = TryOpen(session.SessionId, session.Token.Reveal());
        Assert.NotNull(opened.SocketId);
        return opened.SocketId.Value;
    }

    public void Send(long socket, string type, JsonObject? extra = null)
    {
        var frame = new JsonObject { ["type"] = type };
        foreach (var (key, value) in extra ?? new JsonObject())
        {
            if (value is not null)
                frame[key] = value.DeepClone();
        }
        Sockets.Frame(socket, frame);
        Absorb();
    }

    public void Recv(long socket, bool block, int? timeoutMs = null) =>
        Send(socket, "cli-recv", new JsonObject { ["block"] = block, ["timeoutMs"] = timeoutMs });

    public void Close(long socket)
    {
        Sockets.Close(socket);
        Absorb();
    }

    public void HumanSays(SessionRecord session, string body, string id)
    {
        var page = Sockets.OpenPage(session);
        Sockets.Frame(page, SocketRig.Chat("user-message", session, new JsonObject { ["messageId"] = id, ["body"] = body }));
        Absorb();
    }

    public IReadOnlyList<JsonElement> Results(long socket) =>
        [.. Sockets.Sent(socket).Where(frame => frame.GetProperty("type").GetString() == "cli-recv-result")];

    public IReadOnlyList<string> Outcomes(long socket) => [.. Results(socket).Select(frame => frame.GetProperty("outcome").GetString()!)];

    public TimeSpan? DueOf(Func<string, bool> match) =>
        Timers.Where(pair => match(pair.Key)).Select(pair => (TimeSpan?)(pair.Value - Rig.Now)).OrderBy(due => due).FirstOrDefault();

    public void Advance(TimeSpan by)
    {
        Absorb();
        var target = Rig.Now + by;
        while (_timers.OrderBy(pair => pair.Value).FirstOrDefault(pair => pair.Value <= target) is { Key: { } key } due)
        {
            _timers.Remove(key);
            Rig.Now = due.Value;
            Store.Time.Advance(due.Value - Store.Now);
            Rig.Send(new TimerFired(key));
            Absorb();
        }
        Rig.Now = target;
        Store.Time.Advance(target - Store.Now);
    }

    public void Absorb()
    {
        for (; _seen < Rig.Effects.Count; _seen++)
        {
            switch (Rig.Effects[_seen])
            {
                case StartTimer start:
                    _timers[start.Key] = Rig.Now + start.Due;
                    break;
                case CancelTimer cancel:
                    _timers.Remove(cancel.Key);
                    break;
            }
        }
    }

    public long Count(string sql)
    {
        using var raw = RawDb.Open(Store.Home.DbPath);
        return RawDb.Count(raw, sql);
    }

    public static string Millis(long value) => value.ToString(CultureInfo.InvariantCulture);

    public void Dispose() => Sockets.Dispose();
}

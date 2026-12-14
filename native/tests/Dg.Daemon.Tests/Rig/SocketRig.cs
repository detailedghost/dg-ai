using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Core.Credentials;
using Dg.Daemon.Sessions;

namespace Dg.Daemon.Tests.Rig;

internal sealed class SocketRig : IDisposable
{
    public const string ExtensionOrigin = "moz-extension://abc-123";

    private readonly StoreHome? _home;
    private readonly bool _ownsHome;
    private readonly StoreRig? _store;
    private long _next;

    public SocketRig(bool realStore = false, string? pinned = ExtensionOrigin, Func<DaemonState, DaemonState>? configure = null, StoreHome? home = null, ManualTimeProvider? time = null)
    {
        Rig = new SessionRig(configure) { PinnedOrigin = pinned };
        if (!realStore)
            return;
        _ownsHome = home is null;
        _home = home ?? new StoreHome();
        _store = StoreRig.Open(_home, time: time ?? new ManualTimeProvider(TestStates.Epoch));
        Rig.Store = _store.Interpreter;
    }

    public SessionRig Rig { get; }

    public StoreRig Store => _store ?? throw new InvalidOperationException("the rig has no real store");

    public DaemonState State => Rig.State;

    public long Open(SocketKind kind = SocketKind.Ws, string? origin = ExtensionOrigin, bool localPage = false)
    {
        var id = ++_next;
        Rig.Send(new SocketOpened(id, kind, origin, localPage));
        return id;
    }

    public long OpenCli(Capability? capability, string? origin = null)
    {
        var id = ++_next;
        Rig.Send(new SocketOpened(id, SocketKind.Cli, origin, false) { Capability = capability });
        return id;
    }

    public long OpenPage(SessionRecord session)
    {
        var id = Open(origin: $"http://127.0.0.1:{Rig.Port}", localPage: true);
        Connect(id, session);
        return id;
    }

    public long OpenExtension(SessionRecord? session = null, string? origin = ExtensionOrigin)
    {
        var id = Open(origin: origin);
        if (session is not null)
            Connect(id, session);
        return id;
    }

    public void Frame(long id, JsonObject frame) => Rig.Send(new SocketFrameReceived(id, Encoding.UTF8.GetBytes(frame.ToJsonString())));

    public void Raw(long id, string text) => Rig.Send(new SocketFrameReceived(id, Encoding.UTF8.GetBytes(text)));

    public void Raw(long id, ReadOnlyMemory<byte> bytes) => Rig.Send(new SocketFrameReceived(id, bytes));

    public void Close(long id) => Rig.Send(new SocketClosed(id));

    public void Connect(long id, SessionRecord session, string? extensionVersion = null, JsonNode? pwExtVerbs = null)
    {
        var frame = new JsonObject
        {
            ["type"] = "connect",
            ["sessionId"] = session.SessionId,
            ["token"] = session.Token.Reveal(),
            ["protocolVersion"] = 1,
        };
        if (extensionVersion is not null)
            frame["extensionVersion"] = extensionVersion;
        if (pwExtVerbs is not null)
            frame["pwExtVerbs"] = pwExtVerbs;
        Frame(id, frame);
    }

    public static JsonObject Chat(string type, SessionRecord session, JsonObject? extra = null)
    {
        var frame = new JsonObject
        {
            ["type"] = type,
            ["sessionId"] = session.SessionId,
            ["protocolVersion"] = 1,
            ["token"] = session.Token.Reveal(),
        };
        foreach (var (key, value) in extra ?? new JsonObject())
            frame[key] = value?.DeepClone();
        return frame;
    }

    public IReadOnlyList<JsonElement> Sent(long id) =>
        [.. Rig.Effects.OfType<SendFrame>().Where(send => send.SocketId == id).Select(send => JsonDocument.Parse(send.Payload).RootElement.Clone())];

    public IReadOnlyList<string> SentTypes(long id) => [.. Sent(id).Select(frame => frame.GetProperty("type").GetString()!)];

    public IReadOnlyList<CloseSocket> Closes(long id) => [.. Rig.Effects.OfType<CloseSocket>().Where(close => close.SocketId == id)];

    public int CountOf(long id, string type) => SentTypes(id).Count(found => found == type);

    public void Dispose()
    {
        _store?.Dispose();
        if (_ownsHome)
            _home?.Dispose();
    }
}

using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Daemon.Sessions;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Rig;

internal sealed record SentFrame(long SocketId, string Type, JsonElement Body);

internal sealed class RelayRig : IDisposable
{
    public const string PwExtMinVersion = "8.0.0";
    public const string PwExtOlderVersion = "7.99.0";
    public const string PwExtStepVersion = "9.12.0";
    public const string InboxVersion = "1.11.0";
    public const string ProtoSlug = "account-summary-1a2b3c4d";
    public const string ProtoUrl = "https://example.test/account#_proto=fixture";

    private readonly CliRig _cli;

    public RelayRig(StoreHome? home = null, Func<DaemonState, DaemonState>? configure = null)
    {
        _cli = new CliRig(configure, home: home);
        Session = _cli.Start();
    }

    public CliRig Cli => _cli;

    public SocketRig Sockets => _cli.Sockets;

    public SessionRig Rig => _cli.Rig;

    public SessionRecord Session { get; }

    public string SessionId => Session.SessionId;

    public DaemonState State => Rig.State;

    public long OpenCli() => _cli.Open(Session);

    public long OpenCliFor(SessionRecord session) => _cli.Open(session);

    public long OpenPage() => Sockets.OpenPage(Session);

    public long OpenExtension(string? version = PwExtMinVersion, JsonNode? verbs = null, SessionRecord? session = null)
    {
        var id = Sockets.Open();
        Sockets.Connect(id, session ?? Session, version, verbs);
        _cli.Absorb();
        return id;
    }

    public void Post(long socket, JsonObject frame)
    {
        Sockets.Frame(socket, frame);
        _cli.Absorb();
    }

    public void PostText(long socket, string text)
    {
        Sockets.Raw(socket, text);
        _cli.Absorb();
    }

    public void CloseSession()
    {
        var page = OpenPage();
        Post(page, SocketRig.Chat("session-close", Session));
    }

    public void MarkSessionClosed() =>
        Rig.Patch(state => state with { Sessions = state.Sessions.Put(state.Sessions.Get(SessionId)! with { State = SessionState.Closed }) });

    public void PostBytes(long socket, ReadOnlyMemory<byte> bytes)
    {
        Sockets.Raw(socket, bytes);
        _cli.Absorb();
    }

    public void Close(long socket) => _cli.Close(socket);

    public void Advance(TimeSpan by) => _cli.Advance(by);

    public int InvalidFrames(long socket) => State.Sockets.Get(socket)!.InvalidFrames;

    public IReadOnlyList<JsonElement> Sent(long socket, string type) =>
        [.. Sockets.Sent(socket).Where(frame => frame.GetProperty("type").GetString() == type)];

    public IReadOnlyList<SentFrame> Wire(int from = 0) =>
        [
            .. Rig.Effects.OfType<SendFrame>().Skip(from).Select(send =>
            {
                var body = JsonDocument.Parse(send.Payload).RootElement.Clone();
                return new SentFrame(send.SocketId, body.GetProperty("type").GetString()!, body);
            }),
        ];

    public IReadOnlyList<SentFrame> RelayWire(int from = 0) => [.. Wire(from).Where(frame => frame.Type != "session-list")];

    public int WireMark => Rig.Effects.OfType<SendFrame>().Count();

    public string? TimerKeyOf(string feature, string requestId)
    {
        var tail = RequestKey(SessionId, requestId);
        return _cli.Timers.Keys.SingleOrDefault(key => key.Contains(feature, StringComparison.Ordinal) && key.Contains(tail, StringComparison.Ordinal));
    }

    public static string RequestKey(string sessionId, string requestId) => new JsonArray(sessionId, requestId).ToJsonString();

    public JsonObject Authed(string type, string requestId, JsonObject? extra = null, string? token = null)
    {
        var frame = new JsonObject
        {
            ["type"] = type,
            ["sessionId"] = SessionId,
            ["protocolVersion"] = ChatFormat.ProtocolVersion,
            ["token"] = token ?? Session.Token.Reveal(),
            ["requestId"] = requestId,
        };
        foreach (var (key, value) in extra ?? new JsonObject())
            frame[key] = value?.DeepClone();
        return frame;
    }

    public static JsonObject PwRequest(string requestId, JsonObject? request = null, double? timeoutMs = 60_000)
    {
        var frame = new JsonObject
        {
            ["type"] = PwExtFormat.CliRequestType,
            ["requestId"] = requestId,
            ["request"] = request ?? new JsonObject { ["verb"] = "current" },
        };
        if (timeoutMs is { } ms)
            frame["timeoutMs"] = ms;
        return frame;
    }

    public JsonObject PwResult(string requestId, JsonNode? data = null, bool ok = true, string? error = null, string? token = null)
    {
        var frame = Authed(PwExtFormat.BrowserResultType, requestId, token: token);
        frame["ok"] = ok;
        if (ok)
            frame["data"] = data ?? new JsonObject { ["text"] = "x" };
        else
            frame["error"] = error;
        return frame;
    }

    public static JsonObject InboxRequest(string requestId, JsonObject? request = null, double? timeoutMs = 60_000)
    {
        var frame = new JsonObject
        {
            ["type"] = InboxFormat.CliRequestType,
            ["requestId"] = requestId,
            ["operation"] = "browser",
            ["request"] = request ?? new JsonObject { ["operation"] = "list-folders" },
        };
        if (timeoutMs is { } ms)
            frame["timeoutMs"] = ms;
        return frame;
    }

    public static JsonObject InboxOperation(string requestId, string operation, string? name = null, string? provider = null, JsonNode? profile = null, string? cache = null)
    {
        var frame = new JsonObject { ["type"] = InboxFormat.CliRequestType, ["requestId"] = requestId, ["operation"] = operation };
        if (name is not null)
            frame["name"] = name;
        if (provider is not null)
            frame["provider"] = provider;
        if (profile is not null)
            frame["profile"] = profile.DeepClone();
        if (cache is not null)
            frame["cache"] = cache;
        return frame;
    }

    public JsonObject InboxResult(string requestId, JsonNode? data = null, bool ok = true, string? error = null)
    {
        var frame = Authed(InboxFormat.BrowserResultType, requestId);
        frame["ok"] = ok;
        if (ok)
            frame["data"] = data ?? new JsonObject { ["folders"] = new JsonArray(new JsonObject { ["id"] = "folder-a", ["name"] = "Reviewed" }) };
        else
            frame["error"] = error;
        return frame;
    }

    public static JsonObject ProtoRequest(string requestId, string phase = "scrape", double? timeoutMs = 60_000)
    {
        var frame = new JsonObject
        {
            ["type"] = ProtoFormat.CliRequestType,
            ["requestId"] = requestId,
            ["phase"] = phase,
            ["slug"] = ProtoSlug,
            ["markedUrl"] = ProtoUrl,
        };
        if (timeoutMs is { } ms)
            frame["timeoutMs"] = ms;
        return frame;
    }

    private static byte[] PwImageAnswer(string sessionId, string token, string requestId, string imageBody, string text = "x") =>
        Encoding.UTF8.GetBytes(
            $"{{\"type\":\"{PwExtFormat.BrowserResultType}\",\"protocolVersion\":{ChatFormat.ProtocolVersion},\"sessionId\":\"{sessionId}\",\"token\":\"{token}\",\"requestId\":\"{requestId}\",\"ok\":true,\"data\":{{\"text\":\"{text}\",\"image\":\"{imageBody}\"}}}}"
        );

    public byte[] PwImageAnswer(string requestId, string imageBody, string text = "x") => PwImageAnswer(SessionId, Session.Token.Reveal(), requestId, imageBody, text);

    public static JsonObject StyleGuide() =>
        new()
        {
            ["meta"] = new JsonObject { ["url"] = "https://example.test/account", ["scrapedAt"] = 1, ["sameOrigin"] = true },
            ["tokens"] = new JsonObject
            {
                ["customProps"] = new JsonObject(),
                ["colors"] = new JsonArray("rgb(0, 0, 0)"),
                ["fontStack"] = "sans-serif",
                ["typeScale"] = new JsonArray(),
                ["spacing"] = new JsonArray(),
                ["radii"] = new JsonArray(),
                ["shadows"] = new JsonArray(),
            },
            ["components"] = new JsonObject { ["button"] = new JsonObject(), ["input"] = new JsonObject(), ["link"] = new JsonObject() },
        };

    public static JsonObject ProtoData() => new() { ["kind"] = "style-guide", ["styleGuide"] = StyleGuide() };

    public static JsonObject ProtoVerdict() => new() { ["slug"] = ProtoSlug, ["action"] = "approve", ["selectedKey"] = "compact", ["ts"] = 1 };

    public JsonObject ProtoResult(string requestId, JsonNode? data = null, bool ok = true, string? error = null)
    {
        var frame = Authed(ProtoFormat.BrowserResultType, requestId);
        frame["ok"] = ok;
        if (ok)
            frame["data"] = data ?? ProtoData();
        else
            frame["error"] = error;
        return frame;
    }

    public string ProtoOversizedPreviewReply(string requestId, JsonObject? overrides = null)
    {
        var frame = ProtoResult(requestId, new JsonObject { ["kind"] = "verdict", ["verdict"] = ProtoVerdict(), ["previewDataUrl"] = $"data:image/png;base64,{new string('A', ChatFormat.MaxPayloadBytes)}" });
        foreach (var (key, value) in overrides ?? new JsonObject())
        {
            if (value is null)
                frame.Remove(key);
            else
                frame[key] = value.DeepClone();
        }
        return frame.ToJsonString();
    }

    public static string FrameOfExactBytes(JsonObject frame, string path, int bytes)
    {
        var holder = frame;
        var parts = path.Split('.');
        for (var i = 0; i < parts.Length - 1; i++)
            holder = holder[parts[i]]!.AsObject();
        holder[parts[^1]] = "data:image/png;base64,";
        var baseline = Encoding.UTF8.GetByteCount(frame.ToJsonString());
        holder[parts[^1]] = "data:image/png;base64," + new string('A', bytes - baseline);
        var text = frame.ToJsonString();
        Assert.Equal(bytes, Encoding.UTF8.GetByteCount(text));
        return text;
    }

    public static bool JsonEqual(JsonElement actual, JsonNode expected) => JsonNode.DeepEquals(JsonNode.Parse(actual.GetRawText()), expected);

    public void Dispose() => _cli.Dispose();
}

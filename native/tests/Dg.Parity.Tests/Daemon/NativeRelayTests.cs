using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Parity.Tests.Harness;

namespace Dg.Parity.Tests.Daemon;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class NativeRelayTests
{
    private const string ExtensionOrigin = "chrome-extension://gnjpjelfpbmfphhloebocaafhkfmflhd";
    public static TheoryData<string> Features() => ["pw-ext", "inbox", "proto"];

    private static void Linux() => Assert.SkipUnless(OperatingSystem.IsLinux(), "the harness needs /proc and a POSIX shell");

    private static string BrowserType(string feature) => $"{feature}-browser-request";

    private static string ResultType(string feature) => $"cli-{feature}-result";

    private static JsonArray Steps(NativeDaemonSession daemon, string file, string scenario)
    {
        var path = Path.Combine(FrontDoorHost.Shared.RepoRoot, "pkg", "common", "fixtures", "daemon", "relay", $"{file}.json");
        var text = File.ReadAllText(path).Replace("@@id:A@@", daemon.SessionId, StringComparison.Ordinal).Replace("@@token:A@@", daemon.Token, StringComparison.Ordinal);
        var scenarios = JsonNode.Parse(text)!["scenarios"]!.AsArray();
        return scenarios.Single(item => item!["name"]!.GetValue<string>() == scenario)!["steps"]!.AsArray();
    }

    private static JsonObject Frame(JsonArray steps, string op, string socket, string type) =>
        steps
            .Select(step => step!.AsObject())
            .First(step => step["op"]!.GetValue<string>() == op && step["socket"]?.GetValue<string>() == socket && step["frame"]?["type"]?.GetValue<string>() == type)["frame"]!
            .DeepClone()
            .AsObject();

    private static string Connected(JsonArray steps, string socket) =>
        steps
            .Select(step => step!.AsObject())
            .First(step => step["op"]!.GetValue<string>() == "send" && step["socket"]?.GetValue<string>() == socket && step["frame"]?["type"]?.GetValue<string>() == "connect")["frame"]!["extensionVersion"]!
            .GetValue<string>();

    private static async Task<NativeDaemonSession> StartAsync(NativeHome home)
    {
        var session = await NativeDaemonSession.StartAsync(home);
        Assert.Equal(Path.GetFullPath(session.Daemon.Install), session.Daemon.ExePath());
        return session;
    }

    private sealed class ScriptedPeer(ClientWebSocket socket) : IAsyncDisposable
    {
        public static async Task<ScriptedPeer> ConnectAsync(NativeDaemonSession daemon, string version)
        {
            var socket = new ClientWebSocket();
            socket.Options.Proxy = null;
            socket.Options.SetRequestHeader("Origin", ExtensionOrigin);
            await socket.ConnectAsync(new Uri($"ws://127.0.0.1:{daemon.Port}/ws"), TestContext.Current.CancellationToken);
            var peer = new ScriptedPeer(socket);
            await peer.SendAsync(new JsonObject { ["type"] = "connect", ["sessionId"] = daemon.SessionId, ["token"] = daemon.Token, ["protocolVersion"] = 1, ["extensionVersion"] = version });
            var list = await peer.NextAsync();
            Assert.Equal("session-list", list.GetProperty("type").GetString());
            var phiSites = await peer.NextAsync();
            Assert.Equal("phi-sites", phiSites.GetProperty("type").GetString());
            Assert.True(phiSites.GetProperty("readable").GetBoolean());
            return peer;
        }

        public async Task SendAsync(JsonObject frame) =>
            await socket.SendAsync(Encoding.UTF8.GetBytes(frame.ToJsonString()), WebSocketMessageType.Text, true, TestContext.Current.CancellationToken);

        public async Task<JsonElement> NextAsync()
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
            timeout.CancelAfter(TimeSpan.FromSeconds(10));
            var buffer = new byte[64 * 1024];
            using var message = new MemoryStream();
            WebSocketReceiveResult received;
            do
            {
                received = await socket.ReceiveAsync(buffer, timeout.Token);
                message.Write(buffer, 0, received.Count);
            }
            while (!received.EndOfMessage);
            return JsonDocument.Parse(message.ToArray()).RootElement.Clone();
        }

        public async ValueTask DisposeAsync()
        {
            if (socket.State == WebSocketState.Open)
            {
                try
                {
                    await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "done", CancellationToken.None);
                }
                catch (WebSocketException) { }
            }
            socket.Dispose();
        }
    }

    [Theory]
    [MemberData(nameof(Features))]
    public async Task ScriptedExtensionPeer_AnswersARelayRequestOnANativeDaemon_WithTheResultFrameBunRecorded(string feature)
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        var steps = Steps(daemon, "ends", $"relay-answer-ok-{feature}");
        await using var peer = await ScriptedPeer.ConnectAsync(daemon, Connected(steps, "E"));
        var request = Frame(steps, "send", "C", $"cli-{feature}-request");
        var requestId = request["requestId"]!.GetValue<string>();

        await daemon.SendAsync(request);
        var forwarded = await peer.NextAsync();
        await peer.SendAsync(Frame(steps, "send", "E", $"{feature}-browser-result"));
        var result = await daemon.RelayResultAsync(ResultType(feature), requestId);

        Assert.Equal(BrowserType(feature), forwarded.GetProperty("type").GetString());
        Assert.True(JsonNode.DeepEquals(JsonNode.Parse(forwarded.GetRawText()), Frame(steps, "expect", "E", BrowserType(feature))), forwarded.GetRawText());
        Assert.True(JsonNode.DeepEquals(JsonNode.Parse(result.GetRawText()), Frame(steps, "expect", "C", ResultType(feature))), result.GetRawText());
    }

    [Theory]
    [MemberData(nameof(Features))]
    public async Task RelayRequest_WithNoExtensionPeerOnANativeDaemon_GetsTheBunNoPeerRefusal(string feature)
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        var steps = Steps(daemon, "checks", "relay-no-extension");

        await daemon.SendAsync(Frame(steps, "send", "C", $"cli-{feature}-request"));
        var result = await daemon.RelayResultAsync(ResultType(feature), Frame(steps, "send", "C", $"cli-{feature}-request")["requestId"]!.GetValue<string>());

        Assert.True(JsonNode.DeepEquals(JsonNode.Parse(result.GetRawText()), Frame(steps, "expect", "C", ResultType(feature))), result.GetRawText());
    }

    [Theory]
    [InlineData("pw-ext")]
    [InlineData("inbox")]
    public async Task RelayRequest_OnAnExtensionBelowTheMinimumVersionOnANativeDaemon_GetsTheBunVersionRefusal(string feature)
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        var steps = Steps(daemon, "checks", "relay-old-extension");
        await using var peer = await ScriptedPeer.ConnectAsync(daemon, Connected(steps, "E"));
        var request = Frame(steps, "send", "C", $"cli-{feature}-request");

        await daemon.SendAsync(request);
        var result = await daemon.RelayResultAsync(ResultType(feature), request["requestId"]!.GetValue<string>());

        Assert.True(JsonNode.DeepEquals(JsonNode.Parse(result.GetRawText()), Frame(steps, "expect", "C", ResultType(feature))), result.GetRawText());
    }
}

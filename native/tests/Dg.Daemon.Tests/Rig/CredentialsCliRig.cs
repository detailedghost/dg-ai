using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Daemon.Sessions;

namespace Dg.Daemon.Tests.Rig;

internal sealed class CredentialsCliRig : IDisposable
{
    public const string NotAllowed = "Credential request not allowed for this caller.";
    public const string StorageFailed = "Credential storage failed; check daemon health and encryption key access.";
    public const string ApprovalKeyRefused = "The plugin approval key never leaves the daemon; ask the daemon to sign or verify instead.";
    public const string SealedGet = "Credentials under pw/ are never returned; use dg credentials exec to run a command with them.";
    public const string ApprovalKey = "dg/plugin-approval-key";

    private readonly System.Collections.Concurrent.ConcurrentQueue<IDaemonMessage> _inbox = new();
    private long _request;
    private int _answered;

    public CredentialsCliRig(Func<DaemonState, DaemonState>? configure = null, string path = "/usr/bin:/bin")
    {
        Cli = new CliRig(configure);
        Credentials = CredentialsRig.Open();
        Cli.Rig.Interpreters.Add(Credentials.Interpreter);
        Children = new ChildInterpreter();
        Cli.Rig.Interpreters.Add(new ChildBridge(Children, _inbox));
        Jobs = new Dg.Daemon.Jobs.JobInterpreter(
            new Dg.Daemon.Jobs.JobInterpreterSeams
            {
                Paths = Credentials.Home.Paths,
                Environment = new Dictionary<string, string?> { ["PATH"] = path },
                LoadConfig = () => Cli.Rig.JobsConfig ?? Dg.Core.Json.JsJson.Parse("{}"u8),
                DaemonUrl = () => $"http://127.0.0.1:{Cli.Rig.Port}",
                ReadCredential = _ => null,
            }
        );
        Cli.Rig.Interpreters.Add(new ChildBridge(Jobs, _inbox));
        Session = Cli.Start();
        Socket = Cli.Open(Session);
    }

    public CliRig Cli { get; }

    public Dg.Daemon.Jobs.JobInterpreter Jobs { get; }

    public SessionRig Rig => Cli.Rig;

    public SocketRig Sockets => Cli.Sockets;

    public CredentialsRig Credentials { get; }

    public ChildInterpreter Children { get; }

    public SessionRecord Session { get; }

    public long Socket { get; }

    public string GrantsDir => Credentials.Home.Paths.GrantsDir;

    public JsonObject Frame(string operation, JsonObject? fields = null)
    {
        var frame = new JsonObject
        {
            ["type"] = "cli-credentials-request",
            ["requestId"] = $"req-{++_request}",
            ["operation"] = operation,
        };
        foreach (var (key, value) in fields ?? new JsonObject())
            frame[key] = value?.DeepClone();
        return frame;
    }

    public JsonElement Call(string operation, JsonObject? fields = null, long? socket = null) =>
        Send(socket ?? Socket, Frame(operation, fields));

    public JsonElement Send(long socket, JsonObject frame)
    {
        Sockets.Frame(socket, frame);
        Cli.Absorb();
        return ResultFor(socket, frame["requestId"]!.GetValue<string>());
    }

    public async Task<JsonElement> ResultWhenReadyAsync(long socket, string requestId, TimeSpan limit)
    {
        var deadline = DateTime.UtcNow + limit;
        while (DateTime.UtcNow < deadline)
        {
            Pump();
            if (Sockets.Sent(socket).Any(sent => sent.GetProperty("type").GetString() == "cli-credentials-result" && sent.GetProperty("requestId").GetString() == requestId))
                return ResultFor(socket, requestId);
            await Task.Delay(20);
        }
        throw new TimeoutException($"no result for {requestId}");
    }

    public async Task<DaemonResponse> RequestWhenReadyAsync(string method, string path, string body, IReadOnlyDictionary<string, string> headers, TimeSpan limit)
    {
        var id = Rig.BeginRequest(method, path, body, headers);
        DaemonResponse? answer = null;
        await PumpUntilAsync(() => (answer = Rig.AnswerTo(id)) is not null, limit);
        return answer ?? throw new TimeoutException($"no answer to {method} {path}");
    }

    public bool CompleteSends { get; set; } = true;

    public void Pump()
    {
        while (true)
        {
            if (CompleteSends && _answered < Rig.Effects.Count)
            {
                if (Rig.Effects[_answered++] is SendFrame { CompletionKey: { } key })
                    Rig.Send(new SendCompleted(key));
            }
            else if (_inbox.TryDequeue(out var message))
                Rig.Send(message);
            else
                break;
        }
        Cli.Absorb();
    }

    public async Task<bool> PumpUntilAsync(Func<bool> condition, TimeSpan limit)
    {
        var deadline = DateTime.UtcNow + limit;
        while (DateTime.UtcNow < deadline)
        {
            Pump();
            if (condition())
                return true;
            await Task.Delay(20);
        }
        Pump();
        return condition();
    }

    public async Task<JsonElement> ExecAsync(JsonObject fields, long? socket = null)
    {
        var target = socket ?? Socket;
        var frame = Frame("exec", fields);
        Sockets.Frame(target, frame);
        Cli.Absorb();
        return await ResultWhenReadyAsync(target, frame["requestId"]!.GetValue<string>(), TimeSpan.FromSeconds(20));
    }

    public JsonElement ResultFor(long socket, string requestId) =>
        Sockets
            .Sent(socket)
            .Last(sent => sent.GetProperty("type").GetString() == "cli-credentials-result" && sent.GetProperty("requestId").GetString() == requestId);

    public IReadOnlyList<JsonElement> Outputs(long socket, string requestId) =>
        [.. Sockets.Sent(socket).Where(sent => sent.GetProperty("type").GetString() == "cli-credentials-exec-output" && sent.GetProperty("requestId").GetString() == requestId)];

    public JsonElement Set(string name, string value, JsonObject? meta = null) =>
        Call("set", new JsonObject { ["name"] = name, ["value"] = value, ["meta"] = meta ?? new JsonObject() });

    public JsonElement Get(string name, long? socket = null) => Call("get", new JsonObject { ["name"] = name }, socket);

    public JsonObject GrantAuth(string prefix, string token) => new() { ["prefix"] = prefix, ["token"] = token };

    public (long Socket, string Token) OpenGrantSocket(string prefix)
    {
        Call("grant", new JsonObject { ["prefix"] = prefix });
        var token = File.ReadAllText(Path.Combine(GrantsDir, $"{prefix}.token")).Trim();
        var opened = Cli.TryOpen(
            null,
            null,
            extra: new Dictionary<string, string> { ["X-Dg-Grant-Prefix"] = prefix, ["X-Dg-Grant-Token"] = token }
        );
        Assert.NotNull(opened.SocketId);
        return (opened.SocketId.Value, token);
    }

    public static string Error(JsonElement result) => result.GetProperty("error").GetString()!;

    public static bool Ok(JsonElement result) => result.GetProperty("ok").GetBoolean();

    public void Dispose()
    {
        Children.Dispose();
        Jobs.Dispose();
        Cli.Dispose();
        Credentials.Dispose();
    }

    private sealed class ChildBridge(IEffectInterpreter inner, System.Collections.Concurrent.ConcurrentQueue<IDaemonMessage> inbox) : IEffectInterpreter
    {
        public bool Handles(IDaemonEffect effect) => inner.Handles(effect);

        public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster) => inner.Run(effect, new Forward(inbox));

        private sealed class Forward(System.Collections.Concurrent.ConcurrentQueue<IDaemonMessage> inbox) : IMessagePoster
        {
            public void Post(IDaemonMessage message) => inbox.Enqueue(message);
        }
    }
}

using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Rig;

internal sealed class DispatchRig : IDisposable
{
    private readonly ConcurrentQueue<IDaemonMessage> _inbox = new();
    private readonly string _root = Directory.CreateTempSubdirectory("dg-dispatch-").FullName;
    private readonly List<string> _detached = [];
    private int _answered;
    private bool _disposed;

    public DispatchRig(Func<DaemonState, DaemonState>? configure = null)
    {
        Bin = Directory.CreateDirectory(Path.Combine(_root, "bin")).FullName;
        Cwd = Directory.CreateDirectory(Path.Combine(_root, "cwd")).FullName;
        Cli = new CliRig(configure, path: SearchPath(Bin));
        Children = new ChildInterpreter();
        Cli.Rig.Interpreters.Add(new ChildBridge(Children, _inbox));
        Session = Cli.Start("claude", Cwd);
        CliSocket = Cli.Open(Session);
        Page = Cli.Sockets.OpenPage(Session);
    }

    public CliRig Cli { get; }

    public SessionRig Rig => Cli.Rig;

    public ChildInterpreter Children { get; }

    public SessionRecord Session { get; }

    public long CliSocket { get; }

    public long Page { get; }

    public string Bin { get; }

    public string Cwd { get; }

    public string Root => _root;

    public IReadOnlyList<StartChild> Starts => [.. Rig.Effects.OfType<StartChild>()];

    public IReadOnlyList<KillChild> Kills => [.. Rig.Effects.OfType<KillChild>()];

    public string DetachedPidFile => Path.Combine(_root, "grandchild.pid");

    public string Script(string name, string body)
    {
        if (OperatingSystem.IsWindows())
            throw new PlatformNotSupportedException("scripts need a POSIX shell");
        var path = Path.Combine(Bin, name);
        File.WriteAllText(path, $"#!/bin/sh\n{body}\n");
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return path;
    }

    public static JsonObject Entry(string label, string program, string[]? args = null, string[]? paramNames = null, JsonObject? limits = null)
    {
        var argv = new JsonArray([JsonValue.Create(program), .. (args ?? []).Select(arg => (JsonNode?)JsonValue.Create(arg))]);
        var declared = new JsonArray([.. (paramNames ?? []).Select(name => (JsonNode?)new JsonObject { ["name"] = name, ["type"] = "string" })]);
        var entry = new JsonObject { ["label"] = label, ["params"] = declared, ["argv"] = argv };
        if (limits is not null)
            entry["limits"] = limits;
        return entry;
    }

    public static JsonObject SelfEntry(string label, string mode, string[]? args = null, string[]? paramNames = null, JsonObject? limits = null)
    {
        var (program, _) = DispatchChildMode.SelfCommand();
        return Entry(label, program, DispatchChildMode.Arguments(mode, args ?? []), paramNames, limits);
    }

    public void TrackDetached(string pidFile) => _detached.Add(pidFile);

    public void Publish(params JsonObject[] entries)
    {
        var commands = new JsonArray([.. entries.Select(entry => (JsonNode?)entry)]);
        Cli.Send(CliSocket, "cli-manifest-publish", new JsonObject { ["commands"] = commands });
        Pump();
        Assert.Equal(1, RowCount("SELECT COUNT(*) FROM command_manifests"));
    }

    public void Invoke(string label, JsonObject? parameters = null, SessionRecord? from = null, long? socket = null)
    {
        var frame = SocketRig.Chat("command-invocation", from ?? Session, new JsonObject { ["commandLabel"] = label, ["params"] = parameters ?? new JsonObject() });
        Cli.Sockets.Frame(socket ?? Page, frame);
        Pump();
    }

    public IReadOnlyList<JsonElement> Results(long? socket = null) =>
        [.. Cli.Sockets.Sent(socket ?? Page).Where(frame => frame.GetProperty("type").GetString() == "command-result")];

    public void Pump()
    {
        while (true)
        {
            if (_answered < Rig.Effects.Count)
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

    public async Task<bool> UntilAsync(Func<bool> condition, int seconds = 6)
    {
        var deadline = DateTime.UtcNow.AddSeconds(seconds);
        while (DateTime.UtcNow < deadline)
        {
            Pump();
            if (condition())
                return true;
            await Task.Delay(15);
        }
        Pump();
        return condition();
    }

    public async Task<JsonElement> ResultAsync(int index = 0, long? socket = null)
    {
        Assert.True(await UntilAsync(() => Results(socket).Count > index), $"no command-result number {index + 1}");
        return Results(socket)[index];
    }

    public long RowCount(string sql)
    {
        using var raw = RawDb.Open(Cli.Store.Home.DbPath);
        return RawDb.Count(raw, sql);
    }

    public void Dispose()
    {
        if (_disposed)
            return;
        _disposed = true;
        Children.Dispose();
        Cli.Dispose();
        foreach (var pidFile in _detached)
            KillRecorded(pidFile);
        Directory.Delete(_root, recursive: true);
    }

    private static string SearchPath(string bin)
    {
        var directories = new List<string> { bin };
        if (Environment.ProcessPath is { } self && Path.GetDirectoryName(self) is { Length: > 0 } selfDirectory)
            directories.Add(selfDirectory);
        if (Path.GetDirectoryName(DispatchChildMode.SelfCommand().Program) is { Length: > 0 } hostDirectory)
            directories.Add(hostDirectory);
        directories.AddRange(OperatingSystem.IsWindows() ? [Environment.SystemDirectory] : ["/usr/bin", "/bin"]);
        return string.Join(Path.PathSeparator, directories.Distinct(StringComparer.Ordinal));
    }

    private static void KillRecorded(string pidFile)
    {
        if (!File.Exists(pidFile) || !int.TryParse(File.ReadAllText(pidFile).Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out var pid))
            return;
        try
        {
            using var process = System.Diagnostics.Process.GetProcessById(pid);
            process.Kill();
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
        }
    }

    private sealed class ChildBridge(IEffectInterpreter inner, ConcurrentQueue<IDaemonMessage> inbox) : IEffectInterpreter
    {
        public bool Handles(IDaemonEffect effect) => inner.Handles(effect);

        public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster) => inner.Run(effect, new Forward(inbox));

        private sealed class Forward(ConcurrentQueue<IDaemonMessage> inbox) : IMessagePoster
        {
            public void Post(IDaemonMessage message) => inbox.Enqueue(message);
        }
    }
}

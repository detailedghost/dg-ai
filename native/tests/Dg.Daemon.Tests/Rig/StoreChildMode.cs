#pragma warning disable CA2255
using System.Runtime.CompilerServices;
using System.Text;
using Dg.Core.Paths;
using Dg.Core.Process;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Rig;

internal static class StoreChildMode
{
    public const string ModeVariable = "DG_STORE_CHILD_MODE";

    private const string HoldLockMode = "hold-lock";

    [ModuleInitializer]
    internal static void Dispatch()
    {
        var mode = Environment.GetEnvironmentVariable(ModeVariable);
        if (mode is null || Environment.GetCommandLineArgs().Contains(SetsidWord.Name))
            return;
        Environment.Exit(Run(mode));
    }

    public static CaptureResult Spawn(StoreHome home, string mode, string id, string? other, string gate, Dictionary<string, string?>? extra = null)
    {
        var environment = InheritedEnvironment();
        foreach (var (key, value) in home.Env)
            environment[key] = value;
        environment[ModeVariable] = mode;
        environment["DG_STORE_CHILD_ID"] = id;
        environment["DG_STORE_CHILD_OTHER"] = other;
        environment["DG_STORE_CHILD_GATE"] = gate;
        if (extra is not null)
        {
            foreach (var (key, value) in extra)
                environment[key] = value;
        }
        return Launch(environment);
    }

    public static Task<CaptureResult> SpawnLockHolder(string dbPath, string statement, string gate)
    {
        var environment = InheritedEnvironment();
        environment[ModeVariable] = HoldLockMode;
        environment["DG_STORE_CHILD_DB"] = dbPath;
        environment["DG_STORE_CHILD_STATEMENT"] = statement;
        environment["DG_STORE_CHILD_GATE"] = gate;
        return Task.Run(() => Launch(environment));
    }

    private static Dictionary<string, string?> InheritedEnvironment()
    {
        var environment = new Dictionary<string, string?>(StringComparer.Ordinal);
        foreach (System.Collections.DictionaryEntry entry in Environment.GetEnvironmentVariables())
            environment[(string)entry.Key] = (string?)entry.Value;
        return environment;
    }

    private static CaptureResult Launch(Dictionary<string, string?> environment)
    {
        var self = Environment.ProcessPath ?? throw new InvalidOperationException("the process path is unknown");
        List<string> arguments = Path.GetFileNameWithoutExtension(self) == "dotnet" ? [Environment.GetCommandLineArgs()[0]] : [];
        return ProcessLauncher.Capture(new ProcessStart(self, arguments) { Environment = environment }, TimeSpan.FromSeconds(120));
    }

    private static int HoldLock()
    {
        var gate = Environment.GetEnvironmentVariable("DG_STORE_CHILD_GATE")!;
        using var holder = RawDb.Open(Environment.GetEnvironmentVariable("DG_STORE_CHILD_DB")!, readOnly: false);
        RawDb.Run(holder, Environment.GetEnvironmentVariable("DG_STORE_CHILD_STATEMENT")!);
        File.WriteAllText(Path.Combine(gate, "locked"), "locked");
        WaitFor(Path.Combine(gate, "release"));
        RawDb.Run(holder, "ROLLBACK");
        return 0;
    }

    private static int Run(string mode)
    {
        if (mode == HoldLockMode)
            return HoldLock();
        var id = Environment.GetEnvironmentVariable("DG_STORE_CHILD_ID")!;
        var other = Environment.GetEnvironmentVariable("DG_STORE_CHILD_OTHER");
        var gate = Environment.GetEnvironmentVariable("DG_STORE_CHILD_GATE")!;
        var env = new Dictionary<string, string?>(StringComparer.Ordinal);
        foreach (System.Collections.DictionaryEntry entry in Environment.GetEnvironmentVariables())
            env[(string)entry.Key] = (string?)entry.Value;
        var paths = DgPaths.Resolve(DgPathSeams.Current(env)).GetOrThrow();
        File.WriteAllText(Path.Combine(gate, $"ready-{id}"), "ready");
        WaitFor(Path.Combine(gate, "go"));
        var opened = Assert.IsType<StoreOpened>(StoreBootstrap.Open(paths, new StoreSeams(env)));
        using var interpreter = opened.Interpreter;
        var at = DateTimeOffset.UtcNow;
        var output = new StringBuilder();
        if (mode == "open-write")
        {
            interpreter.Run(new EnsureSessionRow("shared", at), new NullPoster());
            interpreter.Run(new InsertMessage("shared", $"msg-{id}", "user", $"body-{id}", at), new NullPoster());
            File.WriteAllText(Path.Combine(gate, $"done-{id}"), "done");
            WaitFor(Path.Combine(gate, $"done-{other}"));
            var peeked = (MessagesPeeked)interpreter.Run(new PeekAll("shared"), new NullPoster())!;
            output.Append(opened.Meta.KeyId).Append('\n');
            output.Append(Convert.ToBase64String(opened.Meta.WrappedDataKey)).Append('\n');
            output.Append(string.Join(",", peeked.Messages.Select(message => message.Body)));
        }
        else
        {
            var counts = ((ArchivePruned)interpreter.Run(new PruneArchive(at, 0, 10_000), new NullPoster())!).Counts;
            output.Append(counts.Sessions).Append(' ').Append(counts.Messages);
        }
        Console.Out.Write(output.ToString());
        Console.Out.Flush();
        return 0;
    }

    private static void WaitFor(string path)
    {
        var deadline = DateTime.UtcNow.AddSeconds(60);
        while (!File.Exists(path))
        {
            if (DateTime.UtcNow > deadline)
                throw new TimeoutException($"{path} never appeared");
            Thread.Sleep(5);
        }
    }

    private sealed class NullPoster : Dg.Daemon.Runtime.IMessagePoster
    {
        public void Post(Dg.Daemon.State.IDaemonMessage message) { }
    }
}

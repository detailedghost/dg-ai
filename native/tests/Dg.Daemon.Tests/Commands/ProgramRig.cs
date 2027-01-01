using System.Text;
using Dg.Core.Output;
using Dg.Core.Paths;
using Dg.Daemon.Commands;
using Dg.Core.Cli;
using Dg.Daemon.Commands.Cli;
using Dg.Daemon.Gate;

namespace Dg.Daemon.Tests.Commands;

internal sealed class StubVerb(Func<CliResult.Matched, int> behavior) : IVerbHandler
{
    private readonly List<CliResult.Matched> _calls = [];

    public IReadOnlyList<CliResult.Matched> Calls => _calls;

    public ValueTask<int> RunAsync(CliResult.Matched parsed, CancellationToken ct)
    {
        _calls.Add(parsed);
        return ValueTask.FromResult(behavior(parsed));
    }
}

internal sealed class ProgramRig : IDisposable
{
    public const int HandlerExit = 42;

    public static readonly IReadOnlyDictionary<string, string[]> ValidArgv = new Dictionary<string, string[]>(StringComparer.Ordinal)
    {
        ["serve"] = [],
        ["status"] = [],
        ["start"] = [],
        ["stop"] = [],
        ["restart"] = [],
        ["autostart install"] = [],
        ["autostart remove"] = [],
        ["autostart status"] = [],
        ["job add"] = ["--", "echo", "hi"],
        ["job list"] = [],
        ["job status"] = [],
        ["job enable"] = ["x"],
        ["job setup"] = ["x"],
        ["job disable"] = ["x"],
        ["job start"] = ["x"],
        ["job stop"] = ["x"],
        ["job restart"] = ["x"],
        ["job update"] = ["x"],
        ["job remove"] = ["x"],
        ["job logs"] = ["x"],
        ["origin show"] = [],
        ["origin clear"] = [],
        ["sessions clear"] = [],
        ["settings"] = [],
        ["completion"] = ["bash"],
    };

    private readonly MemoryStream _out = new();
    private readonly MemoryStream _err = new();

    public ProgramRig(bool native = true)
    {
        Root = Directory.CreateTempSubdirectory("dg-program-").FullName;
        var home = Path.Combine(Root, "home");
        Directory.CreateDirectory(home);
        Env = new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["HOME"] = home,
            ["DG_HOME"] = Path.Combine(Root, "dg"),
            ["XDG_CONFIG_HOME"] = Path.Combine(home, ".config"),
            ["XDG_DATA_HOME"] = Path.Combine(home, ".local", "share"),
            ["XDG_STATE_HOME"] = Path.Combine(home, ".local", "state"),
            ["XDG_CACHE_HOME"] = Path.Combine(home, ".cache"),
            ["XDG_RUNTIME_DIR"] = Path.Combine(Root, "run"),
            ["DG_BUILD_VERSION"] = "9.9.9-fixture",
        };
        Env["DG_DAEMON_NATIVE"] = native ? "1" : "0";
        Paths = DgPaths.Resolve(DgPathSeams.Current(Env)).GetOrThrow();
        foreach (var path in LeafPaths(DaemonCommandTree.Load(), []))
            Handlers[path] = new StubVerb(_ => HandlerExit);
    }

    public string Root { get; }

    public Dictionary<string, string?> Env { get; }

    public DgPaths Paths { get; }

    public Dictionary<string, StubVerb> Handlers { get; } = new(StringComparer.Ordinal);

    public int TreeLoads { get; private set; }

    public string Stdout => Encoding.UTF8.GetString(_out.ToArray());

    public string Stderr => Encoding.UTF8.GetString(_err.ToArray());

    public byte[] StdoutBytes => _out.ToArray();

    public byte[] StderrBytes => _err.ToArray();

    public static IReadOnlyList<string> LeafPaths(CommandNode root) => LeafPaths(root, []);

    public void StampCurrent() => TestStamp.WriteCurrent(Paths);

    public void LegacyPresent()
    {
        var source = LegacyLayoutProbe.Entries(Paths)[0].Sources[0];
        Directory.CreateDirectory(Path.GetDirectoryName(source)!);
        File.WriteAllText(source, "legacy");
    }

    public DaemonProgram Program(TerminalWidths? widths = null) =>
        new(
            () =>
            {
                TreeLoads++;
                return DaemonCommandTree.Load();
            },
            Handlers.ToDictionary(pair => pair.Key, pair => (IVerbHandler)pair.Value, StringComparer.Ordinal),
            Env,
            widths ?? TerminalWidths.Default,
            new OutputWriter(_out),
            new OutputWriter(_err)
        );

    public async Task<int> RunAsync(IReadOnlyList<string> argv, TerminalWidths? widths = null) =>
        await Program(widths).RunAsync(argv, TestContext.Current.CancellationToken);

    public void Dispose() => Directory.Delete(Root, recursive: true);

    private static List<string> LeafPaths(CommandNode node, string[] prefix)
    {
        var found = new List<string>();
        foreach (var child in node.Commands)
        {
            if (child.Name == "help")
                continue;
            string[] path = [.. prefix, child.Name];
            if (child.Commands.Count == 0)
                found.Add(string.Join(' ', path));
            else
                found.AddRange(LeafPaths(child, path));
        }
        return found;
    }
}

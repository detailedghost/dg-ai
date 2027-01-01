using Dg.Core.Cli;
using Dg.Core.Output;
using Dg.Phone.Cli;
using Dg.Phone.Cli.Verbs;
using Dg.Phone.Read;
using Dg.Phone.Store;
using Dg.Phone.Tests.Listener;
using Dg.Phone.Tests.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Tests.Read;

internal sealed record ReadResult(string Stdout, string Stderr, int Exit);

internal sealed class ReadRig : IDisposable
{
    public const string Version = "9.9.9";

    private readonly PhoneDbHarness _harness;

    public ReadRig()
    {
        Root = Directory.CreateTempSubdirectory("dg-phone-read-").FullName;
        Paths = PidTestPaths.In(Root);
        Env = new Dictionary<string, string?>(StringComparer.Ordinal) { ["DG_HOME"] = Root, ["DG_PATH_FENCE"] = Root };
        _harness = new PhoneDbHarness(dir: Paths.PhoneRoot);
        Db = _harness.Open();
        PhoneDbHarness.SeedKey(Db, "default");
        Db.SetJson("number_key", "\"default\"");
    }

    public string Root { get; }

    public Dg.Core.Paths.DgPaths Paths { get; }

    public Dictionary<string, string?> Env { get; }

    public PhoneDb Db { get; }

    public MutableTime Time => _harness.Time;

    public PhoneDb OtherConnection() => _harness.Open();

    public void Dispose()
    {
        Db.Dispose();
        SqliteConnection.ClearAllPools();
        Directory.Delete(Root, recursive: true);
    }

    public async Task<ReadResult> RunAsync(ReadSeams seams, IReadOnlyList<string> argv, IReadOnlyDictionary<string, string?>? env = null, Func<Stream, Stream>? wrap = null)
    {
        var table = new PhoneVerbTable();
        ReadVerbs.Register(table, seams);
        var merged = new Dictionary<string, string?>(Env, StringComparer.Ordinal);
        foreach (var (key, value) in env ?? new Dictionary<string, string?>())
            merged[key] = value;
        using var stdout = new MemoryStream();
        using var stderr = new MemoryStream();
        var program = new PhoneProgram(
            PhoneCommands.LoadTree,
            table,
            merged,
            TerminalWidths.Default,
            new OutputWriter(wrap is null ? stdout : wrap(stdout)),
            new OutputWriter(stderr),
            Version
        );
        var exit = await program.RunAsync(["phone", .. argv], TestContext.Current.CancellationToken);
        return new ReadResult(System.Text.Encoding.UTF8.GetString(stdout.ToArray()), System.Text.Encoding.UTF8.GetString(stderr.ToArray()), exit);
    }

    public double ClockMs { get; private set; }

    public ReadSeams Seams(Action<double>? onSleep = null, bool listen = false)
    {
        var runStart = ClockMs;
        return new ReadSeams
        {
            Time = Time,
            Listen = listen,
            Random = static () => 0.5,
            Sleep = (span, _) =>
            {
                ClockMs += span.TotalMilliseconds;
                Time.Seconds = PhoneDbHarness.Start + (long)Math.Floor(ClockMs / 1000);
                onSleep?.Invoke(ClockMs - runStart);
                return Task.CompletedTask;
            },
        };
    }
}

using System.Text;
using System.Text.Json;
using Dg.Core.Cli;
using Dg.Core.Output;
using Dg.Core.Paths;
using Dg.Phone.Cli;
using Dg.Phone.Crypto;
using Dg.Phone.Listener;
using Dg.Phone.Local;
using Dg.Phone.Relay;
using Dg.Phone.Send.Text;
using Dg.Phone.Store;
using Dg.Phone.Tests.Listener;
using Dg.Phone.Tests.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Tests.Send.Text;

internal sealed record TextRun(int Exit, string Stdout, string Stderr);

internal sealed class TextRig : IDisposable
{
    public const string Version = "9.9.9-text";

    private readonly string _root = Directory.CreateTempSubdirectory("dg-phone-text-").FullName;
    private readonly PhoneDbHarness _harness;

    public TextRig(byte[]? selfSecret = null)
    {
        Paths = PidTestPaths.In(_root);
        _harness = new PhoneDbHarness(dir: Paths.PhoneRoot);
        Db = _harness.Open();
        SelfSecret = selfSecret ?? System.Security.Cryptography.SHA256.HashData("text:self"u8);
        PhoneDbHarness.SeedKey(Db, "default");
        Db.SetJson("number_key", "\"default\"");
        Keys.Set("default", SelfSecret);
    }

    public DgPaths Paths { get; }

    public PhoneDb Db { get; }

    public byte[] SelfSecret { get; }

    public MutableKeys Keys { get; } = new();

    public Dictionary<string, string?> Env { get; } = new(StringComparer.Ordinal);

    public string SelfNpub => Nip19.EncodeNpub(Schnorr.GetPublicKey(SelfSecret));

    public MutableTime Time => _harness.Time;

    public void Dispose()
    {
        Db.Dispose();
        _harness.Dispose();
    }

    public void SetRelays(params string[] relays) =>
        Db.SetJson("relays", SettingsJson.Array(relays));

    public string AddContact(string handle, byte[] secret, params string[] relays)
    {
        var npub = Nip19.EncodeNpub(Schnorr.GetPublicKey(secret));
        PhoneStore.AddContact(
            Db,
            new ContactRecord(npub, handle, relays, "default", PhoneDbHarness.Start, "accept", null, null, null)
        );
        return npub;
    }

    public void AddGroup(string handle, string subject, params string[] memberNpubs)
    {
        Db.InsertThread(new ThreadRow("t-" + handle[1..], handle, subject, "default", PhoneDbHarness.Start, "new"));
        foreach (var npub in memberNpubs)
            Db.InsertThreadMember("t-" + handle[1..], npub);
    }

    public TextSeams Seams(
        IRelayPool? pool = null,
        Func<CancellationToken, ValueTask<LocalClient?>>? connect = null,
        Func<CancellationToken, ValueTask<string?>>? stdin = null,
        Func<int, HolderVerdict>? verdict = null,
        Dg.Phone.Keys.IKeySource? keys = null,
        Func<string, CancellationToken, ValueTask<LocalClient?>>? connectAt = null,
        TimeSpan? listenerLimit = null,
        Action<PhoneDb>? onOpen = null,
        TimeSpan? printWait = null
    ) =>
        new()
        {
            Time = Time,
            OpenDb = paths =>
            {
                if (PhoneDb.OpenAt(Path.Combine(paths.PhoneRoot, "phone.db"), paths.PhoneRoot, Time) is not Opened opened)
                    return null;
                onOpen?.Invoke(opened.Db);
                return opened.Db;
            },
            Keys = (_, _) => keys ?? Keys,
            CreatePool = _ => pool ?? new RelayPool(TimeProvider.System),
            Connect = connectAt ?? ((_, _) => connect is null ? ValueTask.FromResult<LocalClient?>(null) : connect(CancellationToken.None)),
            ListenerLimit = listenerLimit ?? LocalProtocol.PublishLimit,
            PrintWait = printWait ?? TimeSpan.FromSeconds(5),
            ReadStdin = stdin ?? (_ => ValueTask.FromResult<string?>(null)),
            Verdict = verdict,
        };

    public Task<TextRun> RunAsync(TextSeams seams, params string[] argv) => RunAsync(seams, null, argv);

    public async Task<TextRun> RunAsync(TextSeams seams, Stream? output, string[] argv)
    {
        Dictionary<string, OptionValue> options = new(StringComparer.Ordinal);
        List<string> arguments = [];
        for (var i = 0; i < argv.Length; i++)
        {
            if (argv[i] == "--as")
                options["as"] = new OptionValue(argv[++i], OptionValue.Cli);
            else if (argv[i] is "--phi" or "--image" or "--vault")
            {
                var name = argv[i][2..];
                options[name] = new OptionValue(argv[i] == "--phi" ? true : argv[++i], OptionValue.Cli);
            }
            else
                arguments.Add(argv[i]);
        }
        using var stdout = new MemoryStream();
        using var stderr = new MemoryStream();
        var matched = new CliResult.Matched(["phone", "text"], arguments, options, argv, -1);
        var exit = await new TextVerb(seams).RunAsync(
            new PhoneRun(matched, new PhoneHome(Paths, Env), new OutputWriter(output ?? stdout), new OutputWriter(stderr), Version),
            TestContext.Current.CancellationToken
        );
        return new TextRun(exit, Encoding.UTF8.GetString(stdout.ToArray()), Encoding.UTF8.GetString(stderr.ToArray()));
    }

    public List<string> Rows()
    {
        using var command = Db.Connection.CreateCommand();
        command.CommandText =
            "SELECT id, direction, ts, sender, contact, text, call, read_at, attempts, thread_id, file, phi, received_at, delivered_at, ext, peer_ext FROM messages ORDER BY ts DESC, rowid";
        using var reader = command.ExecuteReader();
        List<string> rows = [];
        while (reader.Read())
        {
            System.Text.Json.Nodes.JsonObject row = [];
            for (var i = 0; i < reader.FieldCount; i++)
            {
                row[reader.GetName(i)] = reader.IsDBNull(i)
                    ? null
                    : reader.GetValue(i) switch
                    {
                        long number => System.Text.Json.Nodes.JsonValue.Create(number),
                        var other => System.Text.Json.Nodes.JsonValue.Create(other.ToString()),
                    };
            }
            rows.Add(row.ToJsonString());
        }
        return rows;
    }
}

using Dg.Phone.Hook;
using Dg.Phone.Store;
using Dg.Phone.Tests.Receive;
using Dg.Phone.Tests.Relay;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Hook;

internal sealed class FakeHookCommand : IHookCommand
{
    private readonly Lock _gate = new();

    public List<string> Payloads { get; } = [];

    public Func<int, bool> Outcome { get; set; } = static _ => true;

    public TaskCompletionSource? Hold { get; set; }

    public int Calls
    {
        get
        {
            lock (_gate)
                return Payloads.Count;
        }
    }

    public List<string> Ids()
    {
        lock (_gate)
            return [.. Payloads.Select(static p => System.Text.Json.JsonDocument.Parse(p).RootElement.GetProperty("id").GetString()!)];
    }

    public async ValueTask<bool> RunAsync(HookTarget target, string stdin)
    {
        int call;
        lock (_gate)
        {
            Payloads.Add(stdin);
            call = Payloads.Count;
        }
        if (Hold is { } hold)
            await hold.Task;
        return Outcome(call);
    }
}

internal sealed class HookRig : IDisposable
{
    public const long Now = PhoneDbHarness.Start;

    private readonly PhoneDbHarness _harness = new();

    public HookRig(bool contact = false)
    {
        Db = _harness.Open();
        PhoneDbHarness.SeedKey(Db, "default");
        if (contact)
            PhoneStore.AddContact(
                Db,
                new ContactRecord("npub1them", "velora", [], "default", Now, "accept", null, null, null)
            );
        Runner = new HookRunner(
            Db,
            new HookTarget(["hook"], 2000),
            Command,
            Time,
            _harness.Dir
        );
    }

    public PhoneDb Db { get; }

    public string Root => _harness.Dir;

    public ManualTime Time { get; } = new(Now);

    public FakeHookCommand Command { get; } = new();

    public HookRunner Runner { get; }

    public void Add(string id, long ts, string sender = "npub1them") =>
        Db.AddMessage(PhoneDbHarness.Message(id, ts, sender));

    public List<Dictionary<string, object?>> Message(string id) =>
        TableDump.Rows(Db, $"SELECT * FROM messages WHERE id = '{id}'");

    public List<string> Unread() =>
        [
            .. TableDump
                .Rows(
                    Db,
                    "SELECT id FROM messages WHERE read_at IS NULL AND id NOT LIKE 'phone-notice-%' ORDER BY ts, id"
                )
                .Select(static row => (string)row["id"]!),
        ];

    public long Attempts(string id) => (long)Message(id)[0]["attempts"]!;

    public void Dispose()
    {
        Runner.Dispose();
        Db.Dispose();
        _harness.Dispose();
    }
}

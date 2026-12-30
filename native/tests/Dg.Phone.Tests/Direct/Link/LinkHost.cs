using Dg.Phone.Direct.Link;
using Dg.Phone.Direct.Offer;
using Dg.Phone.Direct.OptIn;
using Dg.Phone.Listener;
using Dg.Phone.Nostr;
using Dg.Phone.Store;
using Dg.Phone.Tests.Listener;
using Dg.Phone.Tests.Receive;

namespace Dg.Phone.Tests.Direct.Link;

/// <summary>One whole listener with the loopback link network.</summary>
internal sealed class LinkHost : IAsyncDisposable
{
    private readonly ListenerRig _rig;
    private readonly SwitchPool _pool;
    private readonly CancellationTokenSource _stop = new();
    private readonly List<LinkChange> _changes = [];
    private Task _run = Task.CompletedTask;
    private const int UntilLimitMs = 120_000;

    private DirectLinks? _links;

    public LinkHost(SwitchPool pool, Person? me = null, string address = "10.77.0.1")
    {
        _pool = pool;
        Network = new LoopbackNetwork(address);
        _rig = new ListenerRig(hook: false, vaultKeys: false, me: me, seedPeer: false);
    }

    public ListenerRig Rig => _rig;

    public Person Me => _rig.Me;

    public Action<DirectLinks>? OnBuilt { get; set; }

    public SwitchPool? PublishPool { get; set; }

    public LoopbackNetwork Network { get; }

    public DirectLinks Links =>
        Volatile.Read(ref _links) ?? throw new InvalidOperationException("not started");

    public IReadOnlyList<LinkChange> Changes
    {
        get
        {
            lock (_changes)
                return [.. _changes];
        }
    }

    public void Befriend(Person person, string handle)
    {
        PhoneStore.AddContact(
            _rig.Db,
            new ContactRecord(
                person.Npub,
                handle,
                [ListenerRig.RelayUrl],
                "default",
                ListenerRig.Start,
                "accept",
                null,
                null,
                null
            )
        );
        PhoneStore.BumpAdmissionEpoch(_rig.Db);
    }

    public void OptIn(params Person[] people) =>
        _rig.Db.SetJson(
            DirectOptIn.Setting,
            SettingsJson.Array([.. people.Select(static person => person.Npub)])
        );

    public async Task StartAsync()
    {
        var created = 0;
        _run = new ListenerRunner(
            _rig.Options() with
            {
                CreatePool = () => created++ == 0 ? _pool : PublishPool ?? _pool,
                LinkNetwork = Network,
                OnLinks = links =>
                {
                    OnBuilt?.Invoke(links);
                    links.Changed += change =>
                    {
                        lock (_changes)
                            _changes.Add(change);
                    };
                    Volatile.Write(ref _links, links);
                },
            }
        ).RunAsync(_stop.Token);
        await UntilAsync(() => _pool.Subscribers(Me.Pub) > 0, "the live subscription");
    }

    public string? StateOf(Person person)
    {
        foreach (var state in Links.States())
        {
            if (state.Peer == person.Npub)
                return state.State;
        }
        return null;
    }

    public Task UntilStateAsync(Person person, string state) =>
        UntilAsync(() => StateOf(person) == state, $"{state}, not {StateOf(person)}");

    public void Tick() => _rig.Time.Advance(ListenerOptions.KeyWatchInterval);

    public long Rows() =>
        _rig.Count("SELECT COUNT(*) AS n FROM messages WHERE sender != 'phone'");

    public List<DirectBody> Bodies(Person from) => LinkWire.Bodies(_pool, from, Me);

    public async Task StopAsync()
    {
        await _stop.CancelAsync();
        await _run.WaitAsync(TimeSpan.FromSeconds(20), TestContext.Current.CancellationToken);
    }

    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync();
        await _run.WaitAsync(TimeSpan.FromSeconds(20));
        _stop.Dispose();
        _rig.Dispose();
    }

    public static async Task UntilAsync(Func<bool> condition, string what)
    {
        var deadline = Environment.TickCount64 + UntilLimitMs;
        while (!condition())
        {
            if (Environment.TickCount64 >= deadline)
                throw new TimeoutException($"timed out waiting for {what}");
            await Task.Delay(5, TestContext.Current.CancellationToken);
        }
    }
}

/// <summary>Reads and writes kind 25019 as a peer with no listener does.</summary>
internal static class LinkWire
{
    public static List<DirectBody> Bodies(SwitchPool pool, Person from, Person to)
    {
        List<DirectBody> bodies = [];
        foreach (var wrap in pool.Events)
        {
            if (
                Nip59.Unwrap(wrap, [to.Key()]).Rumor
                    is { Kind: NostrKinds.DirectOffer } rumor
                && rumor.Pubkey == from.Pub
                && DirectBodyCodec
                    .Parse(rumor.Tags.First(static tag => tag[0] == NostrTags.Direct)[1])
                    .Body
                    is { } body
            )
                bodies.Add(body);
        }
        return bodies;
    }

    public static async Task<DirectBody> OfferAsync(SwitchPool pool, Person from, Person to)
    {
        DirectBody? found = null;
        await LinkHost.UntilAsync(
            () =>
                (found = Bodies(pool, from, to).LastOrDefault(static b => b.Op == DirectOp.Offer))
                    is not null,
            "an offer"
        );
        return found!;
    }

    public static void Send(SwitchPool pool, Person from, Person to, DirectBody body, long at) =>
        pool.Push(
            Wraps.Control(
                from,
                to.Pub,
                NostrKinds.DirectOffer,
                at,
                [NostrTags.Direct, DirectBodyCodec.Encode(body)]
            )
        );
}

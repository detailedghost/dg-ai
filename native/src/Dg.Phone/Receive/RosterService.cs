using Dg.Phone.Crypto;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Store;

namespace Dg.Phone.Receive;

public sealed class RosterService
{
    public const string IgnoredNote = "phone: roster is off; ignoring a roster";

    private const string AppliedPrefix = "roster_applied_at:";
    private const long FirstRetrySeconds = 10;
    private const long MaxRetrySeconds = 60 * 60;

    private readonly RosterOptions _options;
    private readonly PhoneDb _db;
    private readonly GiftWrapper _wrapper;
    private bool _ignoredNoted;
    private (string Ids, HashSet<string> Npubs)? _ownCache;
    private readonly Dictionary<string, (string Hash, long RetryAt, long Delay)> _failures = new(StringComparer.Ordinal);

    public RosterService(RosterOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        _options = options;
        _db = options.Db;
        _wrapper = new GiftWrapper(options.Time);
    }

    public async ValueTask<bool> SendAsync(
        string npub,
        RosterIntent intent,
        bool force,
        IReadOnlyList<RosterAgent>? agents,
        string? hash,
        CancellationToken cancellationToken
    )
    {
        if (!PhoneStore.ReadRosterOn(_db))
            return false;
        if (PhoneStore.FindContactByNpub(_db, npub) is not { } contact)
            return false;
        var roster = agents ?? await LocalRosterAsync(cancellationToken);
        if (roster is null)
            return false;
        var rosterHash = hash ?? RosterDocument.Hash(roster);
        if (!force && _db.ReadRosterSent(npub) == rosterHash)
            return false;
        if (await _options.Keys.LoadAsync(contact.KeyId, cancellationToken) is not { } loaded)
            return false;
        var relays = PhoneStore.ContactRelays(_db, npub);
        if (relays.Count == 0)
            return false;
        var wrapped = _wrapper.WrapTagged(
            new RumorDraft(
                NostrKinds.Roster,
                "",
                [
                    [RosterDocument.IntentTag, intent.ToTag()],
                    [RosterDocument.BodyTag, RosterDocument.Serialize(roster)],
                ]
            ),
            loaded.Secret,
            NpubCodec.ToHex(npub)
        );
        var pool = _options.CreatePool();
        try
        {
            var report = await RelayPublisher.PublishAsync(
                pool,
                relays,
                wrapped,
                new PublishOptions
                {
                    ConfirmMs = PublishConfirm.Resolve(
                        _options.ConfirmEnv,
                        PhoneStore.ReadPublishConfirm(_db)
                    ),
                },
                _options.Time,
                cancellationToken
            );
            if (!report.ShouldSaveOutgoing)
                return false;
            _db.WriteRosterSent(npub, rosterHash);
            return true;
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            _options.WriteErr?.Invoke("phone: roster was not sent");
            return false;
        }
        finally
        {
            pool.Close(relays);
        }
    }

    public async ValueTask HandleIncomingAsync(
        ControlRumor control,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(control);
        if (!PhoneStore.ReadRosterOn(_db))
        {
            NoteIgnored();
            return;
        }
        if (RosterDocument.FromControl(control) is not { } parsed)
            return;
        if (control.CreatedAt > Now() + ThreadRules.FutureSkewSeconds)
            return;
        if (NpubCodec.TryFromHex(control.From) is not { } sender)
            return;
        if (PhoneStore.FindContactByNpub(_db, sender) is null)
        {
            if ((await CachedOwnNpubsAsync(cancellationToken)).Contains(sender))
                return;
            if (PhoneStore.FindContactByNpub(_db, sender) is null)
            {
                _db.HoldRoster(sender, RosterDocument.Serialize(parsed.Agents), parsed.Intent.ToTag());
                return;
            }
        }
        var own = await OwnNpubsAsync(cancellationToken);
        if (own.Contains(sender))
            return;
        if (_db.GetJson(AppliedPrefix + sender) is { } applied && control.CreatedAt < SettingsJson.ReadLong(applied))
            return;
        var result = RosterApply.Apply(
            _db,
            sender,
            parsed.Agents,
            _options.Time.GetUtcNow().ToUnixTimeSeconds(),
            own
        );
        if (result is ApplyRefused refused)
        {
            if (refused.Reason == "stranger")
                _db.HoldRoster(
                    sender,
                    RosterDocument.Serialize(parsed.Agents),
                    parsed.Intent.ToTag()
                );
            return;
        }
        _db.SetJson(AppliedPrefix + sender, SettingsJson.Number(control.CreatedAt));
        if (parsed.Intent == RosterIntent.Reply)
            RosterReceipts.NoteAnswer(_db, sender, control.CreatedAt);
        if (parsed.Intent == RosterIntent.Offer)
            await SendAsync(sender, RosterIntent.Reply, true, null, null, cancellationToken);
    }

    public async ValueTask AnnounceAsync(string npub, CancellationToken cancellationToken)
    {
        if (!PhoneStore.ReadRosterOn(_db))
            return;
        if (_db.TakeHeldRoster(npub) is { } held && RosterDocument.Parse(held.Body) is { } agents)
        {
            var own = await OwnNpubsAsync(cancellationToken);
            var applied = RosterApply.Apply(
                _db,
                npub,
                agents,
                _options.Time.GetUtcNow().ToUnixTimeSeconds(),
                own
            );
            if (applied is Applied && held.Intent == "offer")
            {
                await SendAsync(npub, RosterIntent.Reply, true, null, null, cancellationToken);
                return;
            }
        }
        await SendAsync(npub, RosterIntent.Offer, true, null, null, cancellationToken);
    }

    public async ValueTask SettleCaughtAsync(
        IReadOnlyList<ControlRumor> controls,
        IReadOnlyList<string> newContacts,
        CancellationToken cancellationToken
    )
    {
        HashSet<string> answered = new(StringComparer.Ordinal);
        foreach (var control in controls)
        {
            if (control.Kind != NostrKinds.Roster)
                continue;
            await HandleIncomingAsync(control, cancellationToken);
            if (NpubCodec.TryFromHex(control.From) is { } sender)
                answered.Add(sender);
        }
        foreach (var npub in newContacts)
        {
            if (!answered.Contains(npub))
                await AnnounceAsync(npub, cancellationToken);
        }
    }

    /// <summary>True while a roster waits for its quiet period or for the next group of contacts.</summary>
    public bool IsPushPending { get; private set; }

    public async ValueTask<int> FlushPushAsync(CancellationToken cancellationToken)
    {
        IsPushPending = false;
        if (!PhoneStore.ReadRosterOn(_db))
            return 0;
        if (_options.Discovery is not { } discovery)
            return 0;
        var discovered = discovery.Discover();
        await SyncIdentitiesAsync(discovered, cancellationToken);
        if (await LocalRosterAsync(discovered, cancellationToken) is not { } agents)
            return 0;
        var hash = RosterDocument.Hash(agents);
        List<string> peers = [];
        Dictionary<string, string> sent = new(StringComparer.Ordinal);
        foreach (var contact in PhoneStore.ListContacts(_db))
        {
            if (contact.Via == "roster")
                continue;
            peers.Add(contact.Npub);
            if (_db.ReadRosterSent(contact.Npub) is { } value)
                sent[contact.Npub] = value;
        }
        var previous = PushState.FromJson(_db.GetJson(PushState.Setting));
        var plan = RosterFlush.Plan(
            new RosterFlushInput(
                _options.Time.GetUtcNow().ToUnixTimeSeconds(),
                hash,
                agents.Count,
                peers,
                sent,
                previous
            )
        );
        IsPushPending = plan.State.Dirty;
        if (previous is null || plan.State.Dirty || plan.State != previous with { Since = plan.State.Since })
            _db.SetJson(PushState.Setting, plan.State.ToJson());
        var delivered = 0;
        HashSet<string> current = new(peers, StringComparer.Ordinal);
        foreach (var stale in _failures.Keys.Where(npub => !current.Contains(npub)).ToList())
            _failures.Remove(stale);
        foreach (var npub in plan.Send)
        {
            var failed = _failures.TryGetValue(npub, out var last) && last.Hash == hash ? last : default;
            if (failed.Hash is not null && Now() < failed.RetryAt)
                continue;
            if (await SendAsync(npub, RosterIntent.Update, false, agents, hash, cancellationToken))
            {
                _failures.Remove(npub);
                delivered++;
                continue;
            }
            var delay = failed.Hash is null ? FirstRetrySeconds : Math.Min(failed.Delay * 2, MaxRetrySeconds);
            _failures[npub] = (hash, Now() + delay, delay);
        }
        return delivered;
    }

    /// <summary>Offers the roster once a day to each paired machine that did not answer an offer made at <paramref name="since"/> or later. Returns the oldest answered offer.</summary>
    public async ValueTask<long> AskForReceiptsAsync(long since, CancellationToken cancellationToken)
    {
        var oldest = long.MaxValue;
        List<string> peers = [];
        foreach (var contact in PhoneStore.ListContacts(_db))
        {
            if (contact.Via == "roster")
                continue;
            peers.Add(contact.Npub);
            oldest = Math.Min(oldest, RosterReceipts.ReadAnswered(_db, contact.Npub));
        }
        var start = peers.IndexOf(RosterReceipts.ReadLastAsked(_db) ?? "") + 1;
        var asked = 0;
        for (var step = 0; step < peers.Count && asked < RosterFlush.Fanout; step++)
        {
            var npub = peers[(start + step) % peers.Count];
            if (RosterReceipts.ReadAnswered(_db, npub) >= since || !RosterReceipts.TryAsk(_db, npub, Now()))
                continue;
            asked++;
            if (!await SendAsync(npub, RosterIntent.Offer, true, null, null, cancellationToken))
                RosterReceipts.ForgetAsk(_db, npub);
        }
        return oldest;
    }

    public ValueTask SyncIdentitiesAsync(CancellationToken cancellationToken) =>
        _options.Discovery is { } discovery
            ? SyncIdentitiesAsync(discovery.Discover(), cancellationToken)
            : ValueTask.CompletedTask;

    private async ValueTask SyncIdentitiesAsync(
        IReadOnlyList<DiscoveredAgent> discovered,
        CancellationToken cancellationToken
    )
    {
        if (_options.EnsureKey is not { } ensure)
            return;
        var found = AgentNames.ForRoster(discovered, RosterDocument.Limit, Now());
        HashSet<string> wanted = new(StringComparer.Ordinal);
        foreach (var agent in found)
            wanted.Add(agent.Handle);
        HashSet<string> have = new(StringComparer.Ordinal);
        foreach (var row in _db.ListIdentities())
            have.Add(row.Handle);
        List<DiscoveredAgent> missing = [];
        foreach (var agent in found)
        {
            if (!have.Contains(agent.Handle))
                missing.Add(agent);
            else if (_db.GetKey($"agent-{agent.Handle}") is null)
                await ensure($"agent-{agent.Handle}", cancellationToken);
        }
        var stored = have.Count;
        if (stored + missing.Count > RosterDocument.HardCap)
        {
            foreach (var handle in _db.IdentityHandlesByAge())
            {
                if (stored + missing.Count <= RosterDocument.HardCap)
                    break;
                if (wanted.Contains(handle))
                    continue;
                _db.RemoveIdentity(handle);
                have.Remove(handle);
                stored--;
            }
        }
        foreach (var agent in missing)
        {
            if (stored >= RosterDocument.HardCap)
                break;
            var keyId = $"agent-{agent.Handle}";
            await ensure(keyId, cancellationToken);
            _db.PutIdentity(agent.Handle, keyId, agent.Runtime);
            have.Add(agent.Handle);
            stored++;
        }
    }

    public ValueTask<List<RosterAgent>?> LocalRosterAsync(CancellationToken cancellationToken) =>
        _options.Discovery is { } discovery
            ? LocalRosterAsync(discovery.Discover(), cancellationToken)
            : ValueTask.FromResult<List<RosterAgent>?>(null);

    private async ValueTask<List<RosterAgent>?> LocalRosterAsync(
        IReadOnlyList<DiscoveredAgent> discovered,
        CancellationToken cancellationToken
    )
    {
        HashSet<string> wanted = new(StringComparer.Ordinal);
        foreach (var agent in AgentNames.ForRoster(discovered, RosterDocument.Limit, Now()))
            wanted.Add(agent.Handle);
        List<RosterAgent> agents = [];
        var held = _options.HeldKeys?.Invoke() ?? [];
        foreach (var row in _db.ListIdentities())
        {
            if (!wanted.Contains(row.Handle) || !HandleRules.IsHandle(row.Handle))
                continue;
            string npub;
            if (HeldPub(held, row.KeyId) is { } pub)
                npub = Nip19.EncodeNpub(Convert.FromHexString(pub));
            else if (await _options.Keys.LoadAsync(row.KeyId, cancellationToken) is { } loaded)
                npub = Nip19.EncodeNpub(Schnorr.GetPublicKey(loaded.Secret));
            else
                continue;
            agents.Add(new RosterAgent(row.Handle, npub, AgentRuntimes.Known(row.Runtime)));
        }
        var canonical = RosterDocument.Canonical(agents);
        return canonical.Count > RosterDocument.Limit
            ? canonical.GetRange(0, RosterDocument.Limit)
            : canonical;
    }

    private static string? HeldPub(IReadOnlyList<KeyEntry> held, string keyId)
    {
        foreach (var key in held)
        {
            if (string.Equals(key.Id, keyId, StringComparison.Ordinal))
                return key.Pub;
        }
        return null;
    }

    private long Now() => _options.Time.GetUtcNow().ToUnixTimeSeconds();

    private void NoteIgnored()
    {
        if (_ignoredNoted)
            return;
        _ignoredNoted = true;
        _options.Debug?.Invoke(IgnoredNote);
    }

    private async ValueTask<HashSet<string>> CachedOwnNpubsAsync(CancellationToken cancellationToken)
    {
        var keyIds = _db.ListKeyIds();
        var ids = string.Join('\n', keyIds);
        if (_ownCache is { } cache && cache.Ids == ids)
            return cache.Npubs;
        var own = await OwnNpubsAsync(cancellationToken);
        _ownCache = own.Count == keyIds.Count ? (ids, own) : null;
        return own;
    }

    private async ValueTask<HashSet<string>> OwnNpubsAsync(CancellationToken cancellationToken)
    {
        HashSet<string> own = new(StringComparer.Ordinal);
        foreach (var id in _db.ListKeyIds())
        {
            try
            {
                if (await _options.Keys.LoadAsync(id, cancellationToken) is { } loaded)
                    own.Add(Nip19.EncodeNpub(Schnorr.GetPublicKey(loaded.Secret)));
            }
            catch (Exception e) when (e is not OperationCanceledException) { }
        }
        return own;
    }
}

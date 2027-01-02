using Dg.Core.Output;
using Dg.Phone.Direct.Link;
using Dg.Phone.Files;
using Dg.Phone.Hook;
using Dg.Phone.Local;
using Dg.Phone.Keys;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Vault;

namespace Dg.Phone.Listener;

public sealed class ListenerRunner(ListenerOptions options)
{
    public async Task RunAsync(CancellationToken stop)
    {
        if (!LockClaim.Claim(options.Paths, options.Pid, options.LockSeams))
            return;
        var session = new Session(options, stop);
        try
        {
            await session.RunAsync();
        }
        finally
        {
            await session.CleanupAsync();
            LockClaim.Release(options.Paths, options.Pid);
        }
    }

    private sealed class Session
    {
        private readonly ListenerOptions _o;
        private readonly CancellationToken _stopToken;
        private readonly Action<string> _log;
        private readonly TaskCompletionSource _stopped = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly Lock _gate = new();
        private IReadOnlyList<KeyEntry> _keys = [];
        private IReadOnlySet<string> _unreadBefore = new HashSet<string>();
        private IReadOnlyList<string> _relays = [];
        private long _replayedEpoch;
        private long _since;
        private bool _pidWritten;
        private bool _stopping;
        private IRelayPool? _pool;
        private IRelayPool? _publishPool;
        private LocalServer? _local;
        private RelayLoop? _loop;
        private Presence? _presence;
        private HookRunner? _hook;
        private FileRequestHandler? _files;
        private ImageReceiver? _images;
        private InboxPipeline? _pipeline;
        private RosterService? _rosters;
        private DirectLinks? _links;
        private string? _lastPushFailure;
        private bool _keyReleased = true;
        private long? _discoveredAt;
        private long _keysLoadedAt;
        private long _retiredAt;
        private string _keysStamp = "";

        public Session(ListenerOptions options, CancellationToken stop)
        {
            _o = options;
            _stopToken = stop;
            _log = options.Log ?? WriteStderr;
            stop.Register(() => _stopped.TrySetResult());
        }

        public async ValueTask CleanupAsync()
        {
            if (_local is not null)
                await _local.DisposeAsync();
            if (_publishPool is IAsyncDisposable publishPool)
                await publishPool.DisposeAsync();
            if (_links is not null)
                await _links.DisposeAsync();
            if (_loop is not null)
                await _loop.DisposeAsync();
            if (_pidWritten)
                PidFile.Remove(_o.Paths);
        }

        public async Task RunAsync()
        {
            var loading = LoadInitialKeysAsync();
            _ = loading.ContinueWith(
                static task => _ = task.Exception,
                TaskContinuationOptions.OnlyOnFaulted
            );
            if (await Task.WhenAny(loading, _stopped.Task) != loading || _stopToken.IsCancellationRequested)
                return;
            var initial = await loading;
            _keys = initial.Keys;
            _unreadBefore = new HashSet<string>(initial.Unreadable, StringComparer.Ordinal);
            _relays = PhoneStore.SubscriptionRelays(_o.Db);
            _pool = _o.CreatePool();
            _since = Now();
            _retiredAt = _o.Time.GetTimestamp();
            _replayedEpoch = PhoneStore.ReadAdmissionEpoch(_o.Db);
            var liveness = _o.Liveness ?? new LivenessOptions
            {
                ConfirmMs = PublishConfirm.Resolve(
                    _o.ConfirmEnv,
                    PhoneStore.ReadPublishConfirm(_o.Db)
                ),
            };
            if (_stopToken.IsCancellationRequested)
            {
                _pool.Close(_relays);
                return;
            }
            WritePid();
            Build(liveness);
            _publishPool = _o.CreatePool();
            _local = LocalServer.Start(
                new LocalServerOptions
                {
                    PhoneRoot = _o.Paths.PhoneRoot,
                    Db = _o.Db,
                    Pool = _publishPool,
                    OwnRelays = () => PhoneStore.ReadRelays(_o.Db),
                    Time = _o.Time,
                    ConfirmMs = () => PublishConfirm.Resolve(_o.ConfirmEnv, PhoneStore.ReadPublishConfirm(_o.Db)),
                    Log = _log,
                    Links = _links is { } links ? links.States : null,
                }
            );
            await _vaultCache!.RefreshAsync();
            var first = _loop!.FetchAsync(_relays, _stopToken).AsTask();
            _ = first.ContinueWith(
                static task => _ = task.Exception,
                TaskContinuationOptions.OnlyOnFaulted
            );
            if (await Task.WhenAny(first, _stopped.Task) != first || _stopToken.IsCancellationRequested)
            {
                await ShutdownAsync();
                return;
            }
            await first;
            var startup = StartupHooksAsync();
            _ = startup.ContinueWith(
                static task => _ = task.Exception,
                TaskContinuationOptions.OnlyOnFaulted
            );
            if (await Task.WhenAny(startup, _stopped.Task) != startup || _stopToken.IsCancellationRequested)
            {
                await ShutdownAsync();
                return;
            }
            _loop.Open();
            _links?.Refresh();
            using var background = new CancellationTokenSource();
            Task[] workers =
            [
                Repeat(ListenerOptions.StuckRetryInterval, Sweep, background.Token),
                Repeat(ListenerOptions.KeyWatchInterval, WatchTickAsync, background.Token),
                LivenessLoopAsync(background.Token),
                PresenceLoopAsync(background.Token),
            ];
            await _stopped.Task;
            await background.CancelAsync();
            await ShutdownAsync();
            await Task.WhenAll(workers);
        }

        private static void WriteStderr(string line) => OutputWriter.Err.WriteLine(line);

        private VaultKeyCache? _vaultCache;

        private long Now() => _o.Time.GetUtcNow().ToUnixTimeSeconds();

        private async Task<LoadedKeys> LoadInitialKeysAsync()
        {
            PhoneStore.RetryPendingCheckpoint(_o.Db);
            var id = PhoneStore.NumberKeyId(_o.Db);
            var number =
                _o.EnsureNumberKey is { } ensure && id is not null && _o.Db.GetKey(id) is { Nsec: not null }
                    ? await ensure(id, _stopToken)
                    : await _o.Keys.LoadNumberKeyAsync(_stopToken)
                        ?? throw new KeyException("the phone number key is missing");
            NoteKeyLoad(_o.Db.KeysStamp());
            var loaded = await _o.Keys.LoadAllAsync(_stopToken);
            return id is null
                ? loaded
                : loaded with { Keys = ListenerKeys.MergeHeld(loaded, [number.ToEntry(id)]) };
        }

        private void Build(LivenessOptions liveness)
        {
            var pool = _pool!;
            var root = _o.Paths.PhoneRoot;
            _vaultCache = new VaultKeyCache(
                new DaemonVaultKeys(_o.VaultGrant, _o.VaultSession, root),
                _o.Time
            );
            _hook = _o.Hook is { } target
                ? new HookRunner(_o.Db, target, _o.HookCommand, _o.Time, root)
                : null;
            var wormhole = new WormholeClient(root, _o.Wormhole);
            _files = new FileRequestHandler(_o.Db, root, wormhole, _o.Time);
            _images = new ImageReceiver(
                new ImageReceiverOptions
                {
                    Db = _o.Db,
                    PhoneRoot = root,
                    Requester = new FileRequester(pool, wormhole, _o.Time),
                    Time = _o.Time,
                    Keys = () => Volatile.Read(ref _keys),
                    OnFinish = NotifyHook,
                    Vault = _vaultCache,
                }
            );
            _links = DirectLinks.IsSupported
                ? new DirectLinks(
                    new DirectLinksOptions
                    {
                        Db = _o.Db,
                        Pool = pool,
                        Pipeline = () => _pipeline!,
                        Keys = () => Volatile.Read(ref _keys),
                        Network = _o.LinkNetwork,
                        ConfirmMs = liveness.ConfirmMs,
                        Time = _o.Time,
                        Log = _log,
                    }
                )
                : null;
            if (_links is { } made)
                _o.OnLinks?.Invoke(made);
            _presence = new Presence(
                new PresenceOptions
                {
                    Db = _o.Db,
                    Pool = pool,
                    Time = _o.Time,
                    Keys = () => Volatile.Read(ref _keys),
                    ConfirmMs = liveness.ConfirmMs,
                    OnOnline = pub =>
                    {
                        _o.Db.RetryImageFetchesFrom(pub, Now());
                        _images!.Wake();
                        _links?.Offer(NpubCodec.FromHex(pub));
                    },
                }
            );
            _rosters = new RosterService(
                new RosterOptions
                {
                    Db = _o.Db,
                    Time = _o.Time,
                    Keys = _o.Keys,
                    CreatePool = _o.CreatePool,
                    ConfirmEnv = _o.ConfirmEnv,
                    WriteErr = _log,
                    Discovery = _o.Discovery,
                    EnsureKey = _o.EnsureKey,
                    HeldKeys = () => Volatile.Read(ref _keys),
                    Debug = _o.Debug,
                }
            );
            _pipeline = new InboxPipeline(
                new InboxOptions
                {
                    Db = _o.Db,
                    Time = _o.Time,
                    Presence = _presence,
                    Rosters = _rosters,
                    PhiVault = new PhiVault(root, _vaultCache, _o.Time),
                    Log = _o.Log,
                    DirectOffers = _links,
                    OnMail = () =>
                    {
                        _images!.Wake();
                        NotifyHook();
                    },
                    OnFileRequest = _files.Handle,
                }
            );
            _loop = new RelayLoop(
                new RelayLoopOptions
                {
                    Pool = pool,
                    Pipeline = _links is { } links
                        ? new RelaySeenPipeline(_pipeline, links.Seen)
                        : _pipeline,
                    Db = _o.Db,
                    Time = _o.Time,
                    Keys = _keys,
                    Relays = _relays,
                    Liveness = liveness,
                    Log = _o.Log,
                }
            );
        }

        private void NotifyHook()
        {
            if (_hook is { } hook)
                _ = hook.NotifyAsync();
        }

        private async Task StartupHooksAsync()
        {
            if (_hook is not { } hook)
                return;
            await hook.NotifyAsync();
            await hook.RetryStuckAsync();
        }

        private void Sweep()
        {
            _o.Db.PruneMessages();
            _ = _vaultCache!.RefreshAsync();
            if (_hook is { } hook)
                _ = hook.RetryStuckAsync();
        }

        private async Task Repeat(TimeSpan interval, Action work, CancellationToken token)
        {
            using var timer = new PeriodicTimer(interval, _o.Time);
            try
            {
                while (await timer.WaitForNextTickAsync(token))
                {
                    try
                    {
                        work();
                    }
                    catch (Exception e) when (e is not (OperationCanceledException or OutOfMemoryException))
                    {
                        _log($"phone: sweep failed: {e.Message}");
                    }
                }
            }
            catch (OperationCanceledException) { }
        }

        private async Task Repeat(TimeSpan interval, Func<Task> work, CancellationToken token)
        {
            using var timer = new PeriodicTimer(interval, _o.Time);
            try
            {
                while (await timer.WaitForNextTickAsync(token))
                    _ = work();
            }
            catch (OperationCanceledException) { }
        }

        private async Task LivenessLoopAsync(CancellationToken token)
        {
            try
            {
                await foreach (var _ in _loop!.LivenessAsync(token)) { }
            }
            catch (OperationCanceledException) { }
        }

        private async Task PresenceLoopAsync(CancellationToken token)
        {
            var gap = _o.Presence;
            _ = _presence!.BeatAsync();
            try
            {
                while (!token.IsCancellationRequested)
                {
                    var wait = TimeSpan.FromMilliseconds(
                        Relay.Liveness.DelayMs(gap.Random(), gap.MinMs, gap.MaxMs)
                    );
                    await Task.Delay(wait, _o.Time, token);
                    await _presence.BeatAsync();
                }
            }
            catch (OperationCanceledException) { }
        }

        private Task WatchTickAsync()
        {
            _links?.Refresh();
            return _loop!.RunExclusiveAsync(WatchAsync, _stopToken).AsTask();
        }

        private void NoteKeyLoad(string stamp)
        {
            _keysStamp = stamp;
            _keysLoadedAt = _o.Time.GetTimestamp();
        }

        private async ValueTask FlushRosterAsync(CancellationToken cancellationToken)
        {
            if (_rosters is not { } rosters)
                return;
            if (!rosters.IsPushPending && _discoveredAt is { } last && _o.Time.GetElapsedTime(last) < ListenerOptions.DiscoveryInterval)
                return;
            _discoveredAt = _o.Time.GetTimestamp();
            try
            {
                await rosters.FlushPushAsync(cancellationToken);
                _lastPushFailure = null;
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                if (!string.Equals(_lastPushFailure, e.Message, StringComparison.Ordinal))
                    _log($"phone: roster push failed: {e.Message}");
                _lastPushFailure = e.Message;
            }
        }

        private async ValueTask RetireKeysAsync(CancellationToken cancellationToken)
        {
            if (_o.RetireKeys is not { } retire || _loop!.HasBacklog || _rosters is not { } rosters)
                return;
            if (_o.Time.GetElapsedTime(_retiredAt) < ListenerOptions.RetireInterval)
                return;
            _retiredAt = _o.Time.GetTimestamp();
            await retire(rosters.AskForReceiptsAsync, cancellationToken);
        }

        private async ValueTask WatchKeysAsync(CancellationToken cancellationToken)
        {
            var stamp = _o.Db.KeysStamp();
            if (stamp == _keysStamp && _o.Time.GetElapsedTime(_keysLoadedAt) < ListenerOptions.KeyReloadInterval)
                return;
            var loaded = await _o.Keys.LoadAllAsync(cancellationToken);
            if (_stopToken.IsCancellationRequested)
                return;
            NoteKeyLoad(stamp);
            var current = _loop!.Keys;
            var merged = ListenerKeys.MergeHeld(loaded, current);
            var next = ListenerKeys.Fingerprint(merged);
            var unreadBefore = _unreadBefore;
            _unreadBefore = new HashSet<string>(loaded.Unreadable, StringComparer.Ordinal);
            if (next == ListenerKeys.Fingerprint(current))
                return;
            var notice = ListenerKeys.Notice(current, merged, unreadBefore);
            Volatile.Write(ref _keys, merged);
            _links?.Refresh();
            _loop.Rekey(merged);
            WritePid();
            PhoneStore.NotePhoneDrift(_o.Db, $"keys:{next}", notice, Now());
            try
            {
                await _loop.CatchUpAsync(_relays, cancellationToken);
            }
            catch (Exception e) when (e is not OperationCanceledException) { }
        }

        private async ValueTask WatchAsync(CancellationToken cancellationToken)
        {
            try
            {
                var keyReleased = PhoneStore.RetryPendingCheckpoint(_o.Db);
                if (!keyReleased && _keyReleased)
                    _log("phone: the old copy of the phone key is still in phone.db-wal; dg tries again at each key check");
                _keyReleased = keyReleased;
                await FlushRosterAsync(cancellationToken);
                if (_stopToken.IsCancellationRequested)
                    return;
                await RetireKeysAsync(cancellationToken);
                await WatchKeysAsync(cancellationToken);
                if (!_stopToken.IsCancellationRequested)
                    await WatchAdmissionAsync(cancellationToken);
                if (!_stopToken.IsCancellationRequested)
                    await _loop!.FetchBacklogAsync(cancellationToken);
            }
            catch (Exception e) when (e is not OperationCanceledException) { }
        }

        private async ValueTask WatchAdmissionAsync(CancellationToken cancellationToken)
        {
            var epoch = PhoneStore.ReadAdmissionEpoch(_o.Db);
            var wanted = PhoneStore.SubscriptionRelays(_o.Db);
            if (epoch == _replayedEpoch && RelayLists.Same(wanted, _relays))
                return;
            var loop = _loop!;
            if (!await loop.TrySwitchRelaysAsync(wanted, cancellationToken))
                return;
            _replayedEpoch = epoch;
            _relays = wanted;
            await loop.CatchUpAsync(wanted, cancellationToken);
            if (!_stopToken.IsCancellationRequested)
                WritePid();
        }

        private void WritePid()
        {
            List<KeyPub> pubs = [];
            foreach (var key in _keys)
                pubs.Add(new KeyPub(key.Id, key.Pub));
            PidFile.Write(
                _o.Paths,
                PidFile.Build(
                    _o.Pid,
                    _since,
                    _o.Hook?.Argv,
                    _o.Hook?.TimeoutMs ?? 0,
                    _relays,
                    pubs,
                    _o.Version
                )
            );
            _pidWritten = true;
        }

        private async Task ShutdownAsync()
        {
            lock (_gate)
            {
                if (_stopping)
                    return;
                _stopping = true;
            }
            if (_local is not null)
                await _local.DisposeAsync();
            if (_publishPool is IAsyncDisposable publishPool)
                await publishPool.DisposeAsync();
            if (_links is not null)
                await _links.DisposeAsync();
            if (_loop is not null)
                await _loop.DisposeAsync();
            _presence?.Stop();
            _hook?.Stop();
            _files?.Stop();
            _images?.Stop();
            await Task.WhenAll(
                _hook is null ? Task.CompletedTask : _hook.SettleAsync(),
                _files is null ? Task.CompletedTask : _files.SettleAsync(),
                _images is null ? Task.CompletedTask : _images.SettleAsync(),
                _presence is null ? Task.CompletedTask : _presence.SettleAsync().AsTask()
            );
            if (_pipeline is not null)
                await _pipeline.SettleAsync();
            _hook?.Dispose();
            _files?.Dispose();
            _images?.Dispose();
        }
    }
}

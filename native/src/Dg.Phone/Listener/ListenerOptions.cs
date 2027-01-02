using Dg.Core.Paths;
using Dg.Phone.Direct.Link;
using Dg.Phone.Files;
using Dg.Phone.Hook;
using Dg.Phone.Keys;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Vault;

namespace Dg.Phone.Listener;

public sealed record PresenceGap
{
    public long MinMs { get; init; } = 4 * 60 * 1000;

    public long MaxMs { get; init; } = 6 * 60 * 1000;

    public Func<double> Random { get; init; } = System.Random.Shared.NextDouble;
}

public sealed record ListenerOptions
{
    public static readonly TimeSpan KeyWatchInterval = TimeSpan.FromSeconds(5);
    public static readonly TimeSpan KeyReloadInterval = TimeSpan.FromSeconds(60);
    public static readonly TimeSpan DiscoveryInterval = TimeSpan.FromSeconds(30);
    public static readonly TimeSpan RetireInterval = TimeSpan.FromMinutes(30);
    public static readonly TimeSpan StuckRetryInterval = TimeSpan.FromMinutes(30);

    public required DgPaths Paths { get; init; }

    public required PhoneDb Db { get; init; }

    public required IKeySource Keys { get; init; }

    public required TimeProvider Time { get; init; }

    public required int Pid { get; init; }

    public required string Version { get; init; }

    public required Func<IRelayPool> CreatePool { get; init; }

    public HookTarget? Hook { get; init; }

    public IHookCommand HookCommand { get; init; } = new ProcessHookCommand();

    public required IVaultGrant VaultGrant { get; init; }

    public IVaultSession? VaultSession { get; init; }

    public WormholeOptions? Wormhole { get; init; }

    public LivenessOptions? Liveness { get; init; }

    public PresenceGap Presence { get; init; } = new();

    public string? ConfirmEnv { get; init; }

    public Action<string>? Log { get; init; }

    public IAgentDiscovery? Discovery { get; init; }

    public Func<string, CancellationToken, ValueTask>? EnsureKey { get; init; }

    public Func<Func<long, CancellationToken, ValueTask<long>>, CancellationToken, ValueTask>? RetireKeys { get; init; }

    public Func<string, CancellationToken, ValueTask<LoadedKey>>? EnsureNumberKey { get; init; }

    public Action<string>? Debug { get; init; }

    internal LockSeams? LockSeams { get; init; }

    internal ILinkNetwork LinkNetwork { get; init; } = LanNetwork.Instance;

    internal Action<DirectLinks>? OnLinks { get; init; }
}

using Dg.Daemon.Crypto;
using Dg.Daemon.DgDb;

namespace Dg.Daemon.Store;

public sealed record StoreSeams(IReadOnlyDictionary<string, string?> Env)
{
    public IKeychainBackend? Keychain { get; init; }

    public IRandomSource? Random { get; init; }

    public TimeProvider? Time { get; init; }

    public int? BusyTimeoutMs { get; init; }

    public IAgeUnwrapper? Age { get; init; }

    public Func<string, IKeychainBackend>? IdentityBackendFor { get; init; }
}

public abstract record AStoreOpenOutcome;

public sealed record StoreOpened(StoreInterpreter Interpreter, CryptoMeta Meta, int UserVersion) : AStoreOpenOutcome
{
    public IReadOnlyList<string> Warnings { get; init; } = [];
}

public sealed record StoreNeedsBunMigration(int UserVersion) : AStoreOpenOutcome;

public sealed record StoreBlocked(string Text) : AStoreOpenOutcome;

using Dg.Core.Paths;

namespace Dg.Daemon.Crypto;

public sealed record KeychainSeams(DgPlatform Platform, IReadOnlyDictionary<string, string?> Env, string HomeDir)
{
    public Func<string, IKeychainBackend>? BackendFor { get; init; }

    public static KeychainSeams Current(IReadOnlyDictionary<string, string?> env)
    {
        ArgumentNullException.ThrowIfNull(env);
        return new KeychainSeams(
            OperatingSystem.IsWindows() ? DgPlatform.Windows
                : OperatingSystem.IsMacOS() ? DgPlatform.MacOs
                : DgPlatform.Linux,
            env,
            Environment.GetFolderPath(Environment.SpecialFolder.UserProfile)
        );
    }
}

public static class KeychainBackends
{
    public static IKeychainBackend? ForPlatform(DgPaths paths, KeychainSeams seams)
    {
        ArgumentNullException.ThrowIfNull(paths);
        ArgumentNullException.ThrowIfNull(seams);
        if (seams.Platform == DgPlatform.Windows)
            return new DpapiBackend(Path.Join(paths.DaemonDir, "key.dpapi"), seams.Env);
        var backendFor = seams.BackendFor ?? NativeBackendFor(seams);
        if (backendFor is null)
            return null;
        var accounts = KeychainAccounts.ForPaths(paths, seams.HomeDir);
        return new ReadThroughBackend(
            GuardedBackend.Wrap(backendFor(accounts.Current)),
            GuardedBackend.Wrap(backendFor(accounts.Legacy))
        );
    }

    private static Func<string, IKeychainBackend>? NativeBackendFor(KeychainSeams seams) =>
        seams.Platform switch
        {
            DgPlatform.Linux => account => new SecretToolBackend(account, seams.Env),
            DgPlatform.MacOs => account => new MacKeychainBackend(account, seams.Env),
            _ => null,
        };

    private sealed class ReadThroughBackend(IKeychainBackend current, IKeychainBackend legacy) : IKeychainBackend
    {
        public string? SourceLabel => current.SourceLabel;

        public KeychainLookup Lookup()
        {
            var found = current.Lookup();
            if (found.Status != KeychainStatus.Absent)
                return found;
            var old = legacy.Lookup();
            return old.Status == KeychainStatus.Absent ? current.Lookup() : old;
        }

        public StoreOutcome Store(string keyBase64) => current.Store(keyBase64);

        public RemoveOutcome Remove() => current.Remove();
    }
}

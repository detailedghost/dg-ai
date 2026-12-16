using Dg.Core.Paths;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.Store;

public sealed record CredentialsOpened(CredentialsInterpreter Interpreter, CryptoMeta Meta);

public static class CredentialsBootstrap
{
    private const string KeySourceVariable = "DG_KEY_SOURCE";

    /// <summary>Opens or creates the 0600 credentials.db and resolves its own data key under the KEK that daemon.db recorded.</summary>
    public static CredentialsOpened Open(DgPaths paths, CryptoMeta kek, StoreSeams seams)
    {
        ArgumentNullException.ThrowIfNull(paths);
        ArgumentNullException.ThrowIfNull(kek);
        ArgumentNullException.ThrowIfNull(seams);
        var random = seams.Random ?? SystemRandomSource.Instance;
        var mode = KeyModes.Parse(seams.Env.TryGetValue(KeySourceVariable, out var raw) ? raw : null);
        var keychain = mode == KeyMode.File ? null : seams.Keychain ?? PlatformKeychain(paths, seams);
        var db = CredentialsDb.Open(paths.DaemonDir, paths.CredentialsDbPath, seams.BusyTimeoutMs ?? DaemonDb.BusyTimeoutMs);
        try
        {
            using var resolved = Resolve(db, new ResolveDataKeyInput(null, paths.KeyPath, mode, keychain), kek, random);
            var box = new CipherBox(resolved.DataKey, random);
            return new CredentialsOpened(new CredentialsInterpreter(db, box, resolved.Meta.FormatVersion, random, paths, seams.Env), resolved.Meta);
        }
        catch
        {
            db.Dispose();
            throw;
        }
    }

    private static ResolvedKey Resolve(CredentialsDb db, ResolveDataKeyInput input, CryptoMeta kek, IRandomSource random)
    {
        if (db.ReadCryptoMeta() is { } existing)
            return KeyResolution.ResolveSibling(input with { Existing = existing }, kek, random);
        ResolvedKey? minted = null;
        try
        {
            return db.InImmediateTransaction(() =>
            {
                minted = KeyResolution.ResolveSibling(input with { Existing = db.ReadCryptoMeta() }, kek, random);
                if (minted.Minted && !db.TryInsertCryptoMeta(minted.Meta))
                    throw new InvalidOperationException("crypto_meta changed inside the write lock");
                return minted;
            });
        }
        catch
        {
            minted?.Dispose();
            throw;
        }
    }

    private static IKeychainBackend? PlatformKeychain(DgPaths paths, StoreSeams seams) =>
        KeychainBackends.ForPlatform(
            paths,
            new KeychainSeams(
                OperatingSystem.IsWindows() ? DgPlatform.Windows
                    : OperatingSystem.IsMacOS() ? DgPlatform.MacOs
                    : DgPlatform.Linux,
                seams.Env,
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile)
            )
        );
}

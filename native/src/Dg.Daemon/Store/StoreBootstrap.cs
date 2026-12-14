using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.Store;

public static class StoreBootstrap
{
    private const string KeySourceVariable = "DG_KEY_SOURCE";
    private const string ClaimLeaseVariable = "DG_CLAIM_LEASE_MS";

    public static AStoreOpenOutcome Open(DgPaths paths, StoreSeams seams)
    {
        ArgumentNullException.ThrowIfNull(paths);
        ArgumentNullException.ThrowIfNull(seams);
        var legacy = Path.Join(paths.LegacyHome, "daemon");
        if (Path.Exists(legacy) && !Path.Exists(paths.DaemonDir))
            return new StoreBlocked($"dg: {legacy} has not moved to {paths.DaemonDir}; run dg install");
        var warnings = new List<string>();
        var options = new DaemonDbOptions { BusyTimeoutMs = seams.BusyTimeoutMs ?? DaemonDb.BusyTimeoutMs, Warn = warnings.Add };
        var outcome = DaemonDb.Open(paths.DbPath, options);
        if (outcome is not DaemonDbOpened opened)
            return new StoreNeedsBunMigration(((DaemonDbNeedsBunMigration)outcome).UserVersion);
        var db = opened.Db;
        try
        {
            return Finish(paths, seams, db, warnings);
        }
        catch
        {
            db.Dispose();
            throw;
        }
    }

    private static StoreOpened Finish(DgPaths paths, StoreSeams seams, DaemonDb db, List<string> warnings)
    {
        var random = seams.Random ?? SystemRandomSource.Instance;
        var time = seams.Time ?? TimeProvider.System;
        var mode = KeyModes.Parse(Env(seams, KeySourceVariable));
        var keychain = mode == KeyMode.File ? null : seams.Keychain ?? PlatformKeychain(paths, seams);
        ResolvedKey? resolved = null;
        try
        {
            resolved = ResolveAndRecord(db, paths, mode, keychain, random);
            warnings.AddRange(resolved.Warnings);
            return Build(db, seams, resolved, random, time, warnings);
        }
        finally
        {
            resolved?.Dispose();
        }
    }

    private static ResolvedKey ResolveAndRecord(DaemonDb db, DgPaths paths, KeyMode mode, IKeychainBackend? keychain, IRandomSource random)
    {
        if (db.ReadCryptoMeta() is { } existing)
            return KeyResolution.Resolve(new ResolveDataKeyInput(existing, paths.KeyPath, mode, keychain), random);
        ResolvedKey? minted = null;
        try
        {
            return db.InImmediateTransaction(() =>
            {
                minted = KeyResolution.Resolve(new ResolveDataKeyInput(db.ReadCryptoMeta(), paths.KeyPath, mode, keychain), random);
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

    private static StoreOpened Build(DaemonDb db, StoreSeams seams, ResolvedKey resolved, IRandomSource random, TimeProvider time, List<string> warnings)
    {
        var box = new CipherBox(resolved.DataKey, random);
        StoreInterpreter? interpreter = null;
        try
        {
            interpreter = new StoreInterpreter(db, box, resolved.Meta, random, time, ClaimLeaseMs(seams), warnings.Add, StoreInterpreter.BlindIndexKey(resolved.DataKey));
            var now = time.GetUtcNow();
            db.EnsureSessionRow(StoreSessionIds.Scheduler, now);
            db.EnsureSessionRow(StoreSessionIds.Overwatch, now);
            return new StoreOpened(interpreter, resolved.Meta, db.UserVersion) { Warnings = warnings };
        }
        catch
        {
            if (interpreter is null)
                box.Dispose();
            else
                interpreter.Dispose();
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

    private static double ClaimLeaseMs(StoreSeams seams)
    {
        if (Env(seams, ClaimLeaseVariable) is not { } raw)
            return StoreLimits.DefaultClaimLeaseMs;
        var parsed = JsNumberParser.Parse(raw);
        return double.IsFinite(parsed) ? parsed : StoreLimits.DefaultClaimLeaseMs;
    }

    private static string? Env(StoreSeams seams, string name) => seams.Env.TryGetValue(name, out var value) ? value : null;
}

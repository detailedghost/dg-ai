using System.Security.Cryptography;
using Dg.Core.Paths;
using Dg.Daemon.Crypto;
using Dg.Daemon.DgDb;
using Microsoft.Data.Sqlite;
using Db = Dg.Daemon.DgDb.DgDb;

namespace Dg.Daemon.Store;

/// <summary>The dg.db backend of the credential store: the cred_ tables sealed with the data key that age unwraps.</summary>
internal static class CredentialsDgDb
{
    public const string LiveFlag = "cred_live";
    public const string Domain = "cred";
    public const int DomainVersion = 1;
    public const string AadScope = "cred_credentials";
    public const int FormatVersion = 1;

    private const string NoSchema = "dg.db is marked live but its \"cred\" domain is not set up";

    public static bool IsLive(DgPaths paths) => Db.IsFlagSet(paths.DgDbPath, LiveFlag);

    public static CredentialsOpened Open(DgPaths paths, StoreSeams seams)
    {
        var random = seams.Random ?? SystemRandomSource.Instance;
        if (Db.Open(paths.DgDbPath, [new DgDbDomain(Domain, DomainVersion)]) is not DgDbOpened { Db: var db })
            throw new InvalidOperationException("dg.db is marked live but cannot be opened");
        CipherBox? box = null;
        CredentialsDb? credentials = null;
        try
        {
            if (db.DomainVersion(Domain) < DomainVersion)
                throw new InvalidOperationException(NoSchema);
            using var dek = Unwrap(paths, seams, db);
            box = new CipherBox(dek.Bytes, random);
            credentials = CredentialsDb.OpenDgDb(db);
            return new CredentialsOpened(new CredentialsInterpreter(credentials, box, AadScope, FormatVersion, random, paths, seams.Env), null);
        }
        catch
        {
            box?.Dispose();
            if (credentials is null)
                db.Dispose();
            else
                credentials.Dispose();
            throw;
        }
    }

    private static UnwrappedDek Unwrap(DgPaths paths, StoreSeams seams, Db db)
    {
        try
        {
            var reader = new AgeIdentityReader(paths.StateDir, KeychainSeams.Current(seams.Env) with { BackendFor = seams.IdentityBackendFor });
            var identity = reader.Require();
            return new DekUnwrap(seams.Age ?? new AgeRunner(seams.Env)).Unwrap(db, identity.Value);
        }
        catch (Exception ex) when (ex is AgeException or AgeIdentityException or InvalidDataException or IOException or UnauthorizedAccessException or SqliteException)
        {
            throw new DekUnavailableException(ex.Message, ex is AgeIdentityException { KeychainUnreachable: true });
        }
    }
}

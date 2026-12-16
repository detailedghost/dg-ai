using System.Text;
using Dg.Core.Paths;
using Dg.Daemon.Tests.Host;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Rig;

internal sealed class StoreHome : IDisposable
{
    private readonly bool _owned;

    public StoreHome(Action<Dictionary<string, string?>>? tweak = null)
    {
        _owned = true;
        Root = Directory.CreateTempSubdirectory("dg-store-").FullName;
        foreach (var sub in new[] { "home", "dg", "run" })
            Directory.CreateDirectory(Path.Combine(Root, sub));
        var env = ServeHarness.Env(Root, 0, null);
        env.Remove("DG_PORT");
        tweak?.Invoke(env);
        Env = env;
        Paths = DgPaths.Resolve(DgPathSeams.Current(env)).GetOrThrow();
    }

    private StoreHome(IReadOnlyDictionary<string, string?> env)
    {
        Root = string.Empty;
        Env = env;
        Paths = DgPaths.Resolve(DgPathSeams.Current(env)).GetOrThrow();
    }

    public string Root { get; }

    public IReadOnlyDictionary<string, string?> Env { get; }

    public DgPaths Paths { get; }

    public string DbPath => Paths.DbPath;

    public string WalPath => Paths.DbPath + "-wal";

    public string ShmPath => Paths.DbPath + "-shm";

    public static StoreHome Over(IReadOnlyDictionary<string, string?> env) => new(env);

    public void WriteKeyFile(byte[] kek, string keyId)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Paths.KeyPath)!);
        var text = $"{{\"keyBase64\":\"{Convert.ToBase64String(kek)}\",\"keyId\":\"{keyId}\",\"formatVersion\":1}}";
        File.WriteAllBytes(Paths.KeyPath, Encoding.UTF8.GetBytes(text));
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(Paths.KeyPath, UnixFileMode.UserRead | UnixFileMode.UserWrite);
    }

    public void Dispose()
    {
        SqliteConnection.ClearAllPools();
        if (_owned && Directory.Exists(Root))
            Directory.Delete(Root, recursive: true);
    }
}

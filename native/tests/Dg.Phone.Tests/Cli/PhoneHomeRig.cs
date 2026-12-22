using System.Security.Cryptography;
using Dg.Core.Paths;
using Dg.Phone.Store;
using Dg.Phone.Tests.Listener;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Cli;

internal sealed class PhoneHomeRig : IDisposable
{
    public PhoneHomeRig(long userVersion = PhoneDb.SchemaVersion, bool database = true, bool storeKey = true)
    {
        Root = Directory.CreateTempSubdirectory("dg-phone-cli-").FullName;
        Paths = PidTestPaths.In(Root);
        Env = new Dictionary<string, string?>(StringComparer.Ordinal) { ["DG_HOME"] = Root, ["DG_PATH_FENCE"] = Root };
        if (!database)
            return;
        var harness = new PhoneDbHarness(userVersion, dir: Paths.PhoneRoot);
        if (userVersion != PhoneDb.SchemaVersion)
            return;
        using var db = harness.Open();
        PhoneDbHarness.Seed(
            db,
            "INSERT OR REPLACE INTO keys (id, nsec, in_store, created_at) VALUES ('default', $nsec, $inStore, 0)",
            ("$nsec", storeKey ? null : "nsec1x"),
            ("$inStore", storeKey ? 1 : 0)
        );
        db.SetJson("number_key", "\"default\"");
    }

    public string Root { get; }

    public DgPaths Paths { get; }

    public Dictionary<string, string?> Env { get; }

    public void Dispose() => Directory.Delete(Root, recursive: true);

    public string Snapshot()
    {
        List<string> lines = [];
        foreach (var file in Directory.EnumerateFileSystemEntries(Root, "*", SearchOption.AllDirectories).Order(StringComparer.Ordinal))
        {
            if (Path.GetFileName(file) is "phone.db-shm" or "phone.db-wal")
                continue;
            var relative = Path.GetRelativePath(Root, file);
            lines.Add(
                File.Exists(file)
                    ? $"{relative} {Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(file)))} {File.GetLastWriteTimeUtc(file).Ticks}"
                    : relative + "/"
            );
        }
        return string.Join('\n', lines);
    }

    public bool WalIsAbsentOrEmpty()
    {
        var wal = Path.Combine(Paths.PhoneRoot, "phone.db-wal");
        return !File.Exists(wal) || new FileInfo(wal).Length == 0;
    }
}

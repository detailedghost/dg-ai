using System.Text.Json;
using Dg.Core.Paths;
using Dg.Daemon.DgDb;
using Db = Dg.Daemon.DgDb.DgDb;

namespace Dg.Daemon.Tests.DgDb;

public sealed class TypageHomeTests : IDisposable
{
    private static readonly byte[] Stanza = "-> mlkem768x25519 "u8.ToArray();

    private readonly string _root = Directory.CreateTempSubdirectory("dg-typage-home-").FullName;

    public static TheoryData<bool> MatchSecond => new(false, true);

    public void Dispose()
    {
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
        Directory.Delete(_root, recursive: true);
    }

    private static int Count(ReadOnlySpan<byte> wrapped)
    {
        var count = 0;
        for (var rest = wrapped; rest.IndexOf(Stanza) is var at and >= 0; rest = rest[(at + Stanza.Length)..])
            count++;
        return count;
    }

    [Theory]
    [MemberData(nameof(MatchSecond))]
    public async Task Unwrap_HomeThatTypageWrapped_GivesTheKeyIdTheScriptReports(bool matchSecond)
    {
        var bun = ExecutableLookup.Which("bun");
        Assert.True(bun is not null, "bun is not on PATH");
        var home = Path.Combine(_root, "dg");
        var user = Path.Combine(_root, "user");
        List<string> arguments = ["run", RepoPaths.Combine("scripts", "dgdb-parity-home.ts")];
        if (matchSecond)
            arguments.Add("--match-second");
        arguments.Add(home);
        var made = await RealAge.RunBunAsync(
            bun,
            arguments,
            new Dictionary<string, string> { ["HOME"] = user, ["USERPROFILE"] = user },
            TestContext.Current.CancellationToken
        );
        using var json = JsonDocument.Parse(made);
        var scriptKeyId = json.RootElement.GetProperty("dekId").GetString()!;
        var env = new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["HOME"] = user,
            ["USERPROFILE"] = user,
            ["DG_HOME"] = home,
            ["DG_AGE_IDENTITY"] = json.RootElement.GetProperty("identityFile").GetString()!,
        };
        var paths = DgPaths.Resolve(DgPathSeams.Current(env)).GetOrThrow();
        var reader = new AgeIdentityReader(
            paths.StateDir,
            AgeTestKit.Seams(env, _ => throw new InvalidOperationException("the keychain must not be built"))
        );
        using var opened = Assert.IsType<DgDbOpened>(Db.Open(paths.DgDbPath, [])).Db;
        var wrapped = Assert.IsType<DgDbBlob>(opened.ReadMeta(DekUnwrap.WrappedKey)).Value;

        using var dek = new DekUnwrap(new AgeUnwrapper()).Unwrap(opened, reader.Require().Value);

        Assert.Equal(matchSecond ? 2 : 1, Count(wrapped));
        Assert.Equal(DekUnwrap.DekBytes, dek.Bytes.Length);
        Assert.Equal(scriptKeyId, dek.KeyId);
    }
}

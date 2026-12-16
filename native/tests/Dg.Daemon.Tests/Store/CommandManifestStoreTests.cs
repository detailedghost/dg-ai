using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Store;

public sealed class CommandManifestStoreTests : IDisposable
{
    private readonly StoreHome _home = new();

    public void Dispose() => _home.Dispose();

    private static JsValue Commands(string label) =>
        JsJson.Parse(Encoding.UTF8.GetBytes("[{\"label\":\"" + label + "\",\"params\":[],\"argv\":[\"git\",\"status\"],\"extra\":{\"kept\":true}}]"));

    private long Count(string sql)
    {
        using var raw = RawDb.Open(_home.DbPath);
        return RawDb.Count(raw, sql);
    }

    [Fact]
    public void SaveCommandManifest_ThenRead_ReturnsTheCommandsWithUnknownPropertiesAndTheSubagents()
    {
        using var rig = StoreRig.Open(_home);

        rig.SaveCommandManifest("s-1", Commands("Status"), ["reviewer", "scribe"]);
        var read = rig.ReadCommandManifest("s-1");

        Assert.Equal(JsJson.Stringify(Commands("Status")), JsJson.Stringify(read.Commands!));
        Assert.Equal(["reviewer", "scribe"], read.Subagents);
    }

    [Fact]
    public void SaveCommandManifest_SessionHasNoRow_CreatesTheSessionRow()
    {
        using var rig = StoreRig.Open(_home);

        rig.SaveCommandManifest("fresh", Commands("A"), []);

        Assert.Equal(1, Count("SELECT COUNT(*) FROM sessions WHERE id = 'fresh'"));
    }

    [Fact]
    public void SaveCommandManifest_SecondSave_ReplacesTheRow()
    {
        using var rig = StoreRig.Open(_home);
        rig.SaveCommandManifest("s-1", Commands("First"), ["a"]);

        rig.SaveCommandManifest("s-1", Commands("Second"), []);

        Assert.Equal(1, Count("SELECT COUNT(*) FROM command_manifests"));
        var read = rig.ReadCommandManifest("s-1");
        Assert.Equal(JsJson.Stringify(Commands("Second")), JsJson.Stringify(read.Commands!));
        Assert.Empty(read.Subagents!);
    }

    [Fact]
    public void ReadCommandManifest_NoRow_GivesNull()
    {
        using var rig = StoreRig.Open(_home);

        var read = rig.ReadCommandManifest("absent");

        Assert.Null(read.Commands);
        Assert.Null(read.Subagents);
    }

    [Fact]
    public void ReadCommandManifest_RowThatFailsToDecrypt_Throws()
    {
        using var rig = StoreRig.Open(_home);
        rig.SaveCommandManifest("s-1", Commands("A"), []);
        using (var raw = RawDb.Open(_home.DbPath, readOnly: false))
            RawDb.Run(raw, "UPDATE command_manifests SET commands_tag = zeroblob(16)");

        Assert.ThrowsAny<Exception>(() => rig.ReadCommandManifest("s-1"));
    }

    [Fact]
    public void SaveCommandManifest_StoredBytes_AreNotPlaintext()
    {
        using var rig = StoreRig.Open(_home);
        rig.SaveCommandManifest("s-1", Commands("Status"), ["reviewer"]);

        using var raw = RawDb.Open(_home.DbPath);
        var stored = (byte[])RawDb.Scalar(raw, "SELECT commands_ciphertext FROM command_manifests")!;

        Assert.DoesNotContain("Status", Encoding.UTF8.GetString(stored), StringComparison.Ordinal);
    }

    [Fact]
    public void StoreScenarios_CoverAgentMessagesAndCommandManifestsRecordedFromBun()
    {
        var names = StoreScenario.Names.ToList();

        Assert.Contains("agent-messages", names);
        Assert.Contains("command-manifests", names);
    }
}

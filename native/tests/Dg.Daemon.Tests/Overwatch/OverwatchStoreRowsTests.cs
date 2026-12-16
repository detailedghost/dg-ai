using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Dg.Daemon.Sessions;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Overwatch;

public sealed partial class OverwatchStoreRowsTests : IDisposable
{
    private const string Secret = "plaintext-marker-7f3a91";
    private readonly CliRig _rig = new();
    private readonly SessionRecord _session;
    private readonly long _cli;

    public OverwatchStoreRowsTests()
    {
        _session = _rig.Start("print-agent");
        _cli = _rig.Open(_session);
    }

    public void Dispose() => _rig.Dispose();

    [GeneratedRegex("^[0-9a-f]{64}$")]
    private static partial Regex HexKey();

    private List<Dictionary<string, string>> Rows(string sql)
    {
        using var raw = RawDb.Open(_rig.Store.Home.DbPath);
        return [.. RawDb.Rows(raw, sql).Select(row => row.ToDictionary(pair => pair.Key, pair => Plain(pair.Value)))];
    }

    private static string Plain(string cell) => cell.StartsWith("s:", StringComparison.Ordinal) || cell.StartsWith("n:", StringComparison.Ordinal) ? cell[2..] : cell;

    private void SetLane(string chat, string task = "task") =>
        _rig.Send(_cli, "cli-overwatch-set", new JsonObject { ["chat"] = chat, ["task"] = task, ["stage"] = "ci", ["kind"] = "chat" });

    [Fact]
    public void Set_WritesABlindIndexKeyOfSixtyFourHexDigitsThatDiffersFromThePlainChatAndFromOtherChats()
    {
        SetLane("print");
        SetLane("web");

        var keys = Rows("SELECT chat_key FROM overwatch_lanes ORDER BY chat_key").Select(row => row["chat_key"]).ToList();

        Assert.Equal(2, keys.Count);
        Assert.All(keys, key => Assert.Matches(HexKey(), key));
        Assert.DoesNotContain("print", keys);
        Assert.NotEqual(keys[0], keys[1]);
    }

    [Fact]
    public void Set_SameChatTwice_UpdatesTheSameRow()
    {
        SetLane("print");
        var first = Rows("SELECT chat_key FROM overwatch_lanes").Single()["chat_key"];

        _rig.Send(_cli, "cli-overwatch-set", new JsonObject { ["chat"] = "print", ["stage"] = "done" });

        var row = Rows("SELECT chat_key, stage FROM overwatch_lanes").Single();
        Assert.Equal(first, row["chat_key"]);
        Assert.Equal("done", row["stage"]);
    }

    [Fact]
    public void Merged_WritesAnIdOfSixtyFourHexDigitsAndAUtcIsoStamp()
    {
        _rig.Send(_cli, "cli-overwatch-merged", new JsonObject { ["mr"] = "!298", ["title"] = "Launch checklist" });

        var row = Rows("SELECT id, at FROM overwatch_merges").Single();

        Assert.Matches(HexKey(), row["id"]);
        Assert.Equal(TestStates.Epoch.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'"), row["at"]);
    }

    [Fact]
    public void Launch_WritesTheSingleSettingsRowWithEncryptedTimes()
    {
        _rig.Send(_cli, "cli-overwatch-launch", new JsonObject { ["goLive"] = "2026-10-24T14:00:00.000Z" });

        var row = Rows("SELECT id, length(go_live_iv) AS iv, length(go_live_tag) AS tag, go_no_go_ciphertext IS NULL AS no_go FROM overwatch_settings").Single();

        Assert.Equal("1", row["id"]);
        Assert.Equal("12", row["iv"]);
        Assert.Equal("16", row["tag"]);
        Assert.Equal("1", row["no_go"]);
    }

    [Fact]
    public void Open_CreatesTheOverwatchSessionRowThatTheLanesReference()
    {
        Assert.Equal(1, _rig.Count($"SELECT COUNT(*) FROM sessions WHERE id = '{ChatFormat.OverwatchSessionId}'"));
    }

    [Fact]
    public void Writes_KeepEveryPlaintextOutOfTheDatabaseFiles()
    {
        _rig.Send(_cli, "cli-overwatch-set", new JsonObject { ["chat"] = $"chat-{Secret}", ["task"] = $"task-{Secret}", ["stage"] = "ci", ["kind"] = "chat", ["next"] = $"next-{Secret}", ["mr"] = $"mr-{Secret}" });
        _rig.Send(_cli, "cli-overwatch-merged", new JsonObject { ["mr"] = $"merge-{Secret}", ["title"] = $"title-{Secret}" });
        _rig.Send(_cli, "cli-overwatch-launch", new JsonObject { ["goLive"] = "2026-10-24T14:00:00.000Z" });
        Assert.Equal(3, _rig.Count("SELECT (SELECT COUNT(*) FROM overwatch_lanes) + (SELECT COUNT(*) FROM overwatch_merges) + (SELECT COUNT(*) FROM overwatch_settings)"));
        var needle = Encoding.UTF8.GetBytes(Secret);

        foreach (var path in new[] { _rig.Store.Home.DbPath, _rig.Store.Home.WalPath }.Where(File.Exists))
        {
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            using var memory = new MemoryStream();
            stream.CopyTo(memory);
            Assert.True(memory.ToArray().AsSpan().IndexOf(needle) < 0, $"{path} holds a plaintext value");
        }
    }

    [Fact]
    public void OverwatchLane_ToString_HoldsNoPayloadText()
    {
        var lane = new OverwatchLane
        {
            Chat = $"chat-{Secret}",
            Task = $"task-{Secret}",
            Stage = "review",
            Mr = $"mr-{Secret}",
            Eta = $"eta-{Secret}",
            Next = $"next-{Secret}",
            Url = $"https://example.test/{Secret}",
            Kind = "chat",
            Publisher = $"publisher-{Secret}",
            UpdatedAt = "2026-03-14T09:00:00.000Z",
        };

        Assert.DoesNotContain(Secret, lane.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain("chat-", lane.ToString(), StringComparison.Ordinal);
    }
}

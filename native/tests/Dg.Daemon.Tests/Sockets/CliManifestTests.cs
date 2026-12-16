using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Sockets;

[UnsupportedOSPlatform("windows")]
public sealed class CliManifestTests : IDisposable
{
    private const int BroadcastMs = 25;
    private readonly string _bin = Directory.CreateTempSubdirectory("dg-manifest-bin-").FullName;

    public CliManifestTests()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs POSIX executables and symlinks");
        foreach (var name in new[] { "tool", "sh", "python3.12" })
            Executable(name);
        File.CreateSymbolicLink(Path.Combine(_bin, "harmless"), Path.Combine(_bin, "sh"));
    }

    private void Executable(string name)
    {
        var path = Path.Combine(_bin, name);
        File.WriteAllText(path, "#!/bin/sh\nexit 0\n");
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }

    public void Dispose() => Directory.Delete(_bin, recursive: true);

    private CliRig NewRig() => new(path: _bin);

    private static JsonObject Entry(string label, string program, JsonObject? extra = null)
    {
        var entry = new JsonObject { ["label"] = label, ["params"] = new JsonArray(), ["argv"] = new JsonArray(program) };
        foreach (var (key, value) in extra ?? new JsonObject())
            entry[key] = value?.DeepClone();
        return entry;
    }

    private static JsonObject Publish(JsonArray commands, JsonArray? subagents = null) =>
        new() { ["commands"] = commands, ["subagents"] = subagents };

    private static IReadOnlyList<JsonElement> Manifests(CliRig rig, long page) =>
        [.. rig.Sockets.Sent(page).Where(frame => frame.GetProperty("type").GetString() == "manifest-publish")];

    private static string ErrorOf(CliRig rig, long cli) => rig.Sockets.Sent(cli).Last().GetProperty("message").GetString()!;

    [Fact]
    public void Publish_ValidManifest_StoresARowAndBroadcastsAfterTwentyFiveMilliseconds()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        var page = rig.Sockets.OpenPage(session);
        var commands = new JsonArray(Entry("Tool", "tool", new JsonObject { ["future"] = "kept" }));

        rig.Send(cli, "cli-manifest-publish", Publish(commands));

        Assert.Equal(1, rig.Count("SELECT COUNT(*) FROM command_manifests"));
        Assert.Empty(Manifests(rig, page));
        Assert.Contains(TimeSpan.FromMilliseconds(BroadcastMs), rig.Timers.Values.Select(due => due - rig.Rig.Now));
        rig.Advance(TimeSpan.FromMilliseconds(BroadcastMs - 1));
        Assert.Empty(Manifests(rig, page));
        rig.Advance(TimeSpan.FromMilliseconds(1));
        var frame = Assert.Single(Manifests(rig, page));
        Assert.Equal(session.SessionId, frame.GetProperty("sessionId").GetString());
        Assert.Equal("kept", frame.GetProperty("commands")[0].GetProperty("future").GetString());
        Assert.False(frame.TryGetProperty("subagents", out _));
    }

    [Fact]
    public void Publish_WithSubagents_BroadcastsThemToo()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        var page = rig.Sockets.OpenPage(session);

        rig.Send(cli, "cli-manifest-publish", Publish([Entry("Tool", "tool")], ["reviewer", "scribe"]));
        rig.Advance(TimeSpan.FromMilliseconds(BroadcastMs));

        var frame = Assert.Single(Manifests(rig, page));
        Assert.Equal(["reviewer", "scribe"], frame.GetProperty("subagents").EnumerateArray().Select(item => item.GetString()));
    }

    [Fact]
    public void Publish_PageThatConnectsBeforeTheTimerFires_IsAmongTheTargets()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Send(cli, "cli-manifest-publish", Publish([Entry("Tool", "tool")]));
        rig.Advance(TimeSpan.FromMilliseconds(10));
        var late = rig.Sockets.OpenPage(session);

        rig.Advance(TimeSpan.FromMilliseconds(BroadcastMs));

        Assert.Single(Manifests(rig, late));
    }

    [Fact]
    public void Publish_TwiceInsideTheBroadcastWindow_GivesTwoBroadcasts()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        var page = rig.Sockets.OpenPage(session);

        rig.Send(cli, "cli-manifest-publish", Publish([Entry("First", "tool")]));
        rig.Advance(TimeSpan.FromMilliseconds(10));
        rig.Send(cli, "cli-manifest-publish", Publish([Entry("Second", "tool")]));
        rig.Advance(TimeSpan.FromMilliseconds(BroadcastMs));

        var labels = Manifests(rig, page).Select(frame => frame.GetProperty("commands")[0].GetProperty("label").GetString());
        Assert.Equal(["First", "Second"], labels);
    }

    [Fact]
    public void Publish_TenMillisecondsBeforeSigterm_GivesNoBroadcast()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        var page = rig.Sockets.OpenPage(session);
        rig.Send(cli, "cli-manifest-publish", Publish([Entry("Tool", "tool")]));
        rig.Advance(TimeSpan.FromMilliseconds(10));

        rig.Rig.Shutdown();
        rig.Advance(TimeSpan.FromSeconds(1));

        Assert.Empty(Manifests(rig, page));
    }

    [Fact]
    public void Publish_OverTheByteCap_GetsTheBunErrorAndStoresNothing()
    {
        using var rig = NewRig();
        var cli = rig.Open(rig.Start());
        var commands = new JsonArray(Entry(new string('x', ChatFormat.MaxManifestBytes), "tool"));
        var bytes = Encoding.UTF8.GetByteCount(commands.ToJsonString());

        rig.Send(cli, "cli-manifest-publish", Publish(commands));

        Assert.Equal($"command manifest of {bytes} bytes exceeds CHAT_MAX_MANIFEST_BYTES ({ChatFormat.MaxManifestBytes})", ErrorOf(rig, cli));
        Assert.Equal(0, rig.Count("SELECT COUNT(*) FROM command_manifests"));
        Assert.Empty(rig.Timers);
    }

    public static TheoryData<string, string> Refusals() =>
        new()
        {
            { "no-such-tool-xyz", """executable "no-such-tool-xyz" does not resolve on PATH""" },
            { "sh", """resolves "sh" to forbidden shell or script host "sh" """ },
            { "python3.12", """resolves "python3.12" to forbidden shell or script host "python3.12" """ },
            { "harmless", """resolves "harmless" to forbidden shell or script host "sh" """ },
        };

    [Theory]
    [MemberData(nameof(Refusals))]
    public void Publish_CommandThatDoesNotPass_NamesTheEntryAndStoresNothing(string program, string reason)
    {
        using var rig = NewRig();
        var cli = rig.Open(rig.Start());
        var commands = new JsonArray(Entry("Fine", "tool"), Entry("Bad one", program));

        rig.Send(cli, "cli-manifest-publish", Publish(commands));

        Assert.Equal($"command manifest[1] (Bad one) {reason.TrimEnd()}", ErrorOf(rig, cli));
        Assert.Equal(0, rig.Count("SELECT COUNT(*) FROM command_manifests"));
        Assert.Empty(rig.Timers);
    }

    [Fact]
    public void Publish_InvalidManifestShape_IsAnInvalidFrame()
    {
        using var rig = NewRig();
        var cli = rig.Open(rig.Start());

        rig.Send(cli, "cli-manifest-publish", new JsonObject { ["commands"] = "not an array" });

        Assert.Equal("error", rig.Sockets.SentTypes(cli).Last());
        Assert.Equal(1, rig.Rig.State.Sockets.Get(cli)!.InvalidFrames);
        Assert.Equal(0, rig.Count("SELECT COUNT(*) FROM command_manifests"));
    }

    [Fact]
    public void AgentGone_AfterAManifestPublish_LeavesAfterTheManifestBroadcast()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        var page = rig.Sockets.OpenPage(session);
        rig.Send(cli, "cli-manifest-publish", Publish([Entry("Tool", "tool")]));

        rig.Rig.Send(new CliDetached(session.SessionId));
        rig.Absorb();
        rig.Advance(TimeSpan.FromMilliseconds(SocketLimits.AgentGoneDelayMs));

        var types = rig.Sockets.Sent(page).Select(frame => (Type: frame.GetProperty("type").GetString(), State: frame.TryGetProperty("state", out var state) ? state.GetString() : null)).ToList();
        var manifest = types.FindIndex(item => item.Type == "manifest-publish");
        var gone = types.FindIndex(item => item is { Type: "progress", State: "agent-gone" });
        Assert.True(manifest >= 0 && gone > manifest);
    }

    private static string? StoredSubagent(CliRig rig, string id)
    {
        using var raw = RawDb.Open(rig.Store.Home.DbPath);
        var value = RawDb.Scalar(raw, $"SELECT subagent_name FROM messages WHERE id = '{id}'");
        return value is null or DBNull ? null : (string)value;
    }

    [Fact]
    public void UserMessage_NamingAPublishedSubagent_StoresTheNameAndDeliversItToRecv()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Send(cli, "cli-manifest-publish", Publish([Entry("Tool", "tool")], ["reviewer", "scribe"]));

        rig.HumanSays(session, "please ask @scribe to summarize", "m-sub");
        rig.Recv(cli, block: false);

        Assert.Equal("scribe", StoredSubagent(rig, "m-sub"));
        var delivered = Assert.Single(rig.Results(cli)).GetProperty("message");
        Assert.Equal("scribe", delivered.GetProperty("subagentName").GetString());
    }

    [Fact]
    public void UserMessage_NamingAnUnpublishedSubagent_StoresNoName()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Send(cli, "cli-manifest-publish", Publish([Entry("Tool", "tool")], ["reviewer"]));

        rig.HumanSays(session, "ask @ghost", "m-ghost");

        Assert.Null(StoredSubagent(rig, "m-ghost"));
    }

    [Fact]
    public void UserMessage_AfterAManifestWithNoSubagents_StoresNoName()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Send(cli, "cli-manifest-publish", Publish([Entry("Tool", "tool")]));

        rig.HumanSays(session, "ask @reviewer", "m-none");

        Assert.Null(StoredSubagent(rig, "m-none"));
    }

    [Fact]
    public void UserMessage_WithNoManifestPublished_StoresNoNameAndStillAcks()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var page = rig.Sockets.OpenPage(session);

        rig.Sockets.Frame(page, SocketRig.Chat("user-message", session, new JsonObject { ["messageId"] = "m-bare", ["body"] = "ask @reviewer" }));

        Assert.Null(StoredSubagent(rig, "m-bare"));
        Assert.Contains(rig.Sockets.Sent(page), frame => frame.GetProperty("type").GetString() == "ack" && frame.GetProperty("messageId").GetString() == "m-bare");
    }

    [Fact]
    public void UserMessage_OverTheBodyCap_DoesNotReadTheManifestOrStoreARow()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Send(cli, "cli-manifest-publish", Publish([Entry("Tool", "tool")], ["reviewer"]));
        var page = rig.Sockets.OpenPage(session);
        rig.Rig.Clear();

        rig.Sockets.Frame(
            page,
            SocketRig.Chat("user-message", session, new JsonObject { ["messageId"] = "m-big", ["body"] = "@reviewer " + new string('x', ChatFormat.MaxMessageBodyBytes) })
        );

        Assert.Empty(rig.Rig.EffectsOf<ReadSubagentNames>());
        Assert.Equal(0, rig.Count("SELECT COUNT(*) FROM messages WHERE id = 'm-big'"));
    }

    [Fact]
    public void UserMessage_NamingASubagent_ReadsTheManifestBeforeTheInsertAndAcksAfterIt()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Send(cli, "cli-manifest-publish", Publish([Entry("Tool", "tool")], ["reviewer"]));
        var page = rig.Sockets.OpenPage(session);
        rig.Rig.Clear();

        rig.Sockets.Frame(page, SocketRig.Chat("user-message", session, new JsonObject { ["messageId"] = "m-order", ["body"] = "@reviewer go" }));

        var kinds = rig.Rig.Effects.Select(effect => effect.GetType()).ToList();
        var read = kinds.IndexOf(typeof(ReadSubagentNames));
        var insert = kinds.IndexOf(typeof(InsertMessage));
        Assert.True(read >= 0 && insert > read);
        Assert.Contains(rig.Sockets.Sent(page), frame => frame.GetProperty("type").GetString() == "ack" && frame.GetProperty("messageId").GetString() == "m-order");
    }

    [Fact]
    public void UserMessage_AfterACorruptSubagentsBlob_ClosesThePageWith1011AndStoresNoRowAndSendsNoAck()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Send(cli, "cli-manifest-publish", Publish([Entry("Tool", "tool")], ["reviewer"]));
        using (var raw = RawDb.Open(rig.Store.Home.DbPath, readOnly: false))
            RawDb.Run(raw, "UPDATE command_manifests SET subagents_tag = zeroblob(16)");
        var page = rig.Sockets.OpenPage(session);

        rig.Sockets.Frame(page, SocketRig.Chat("user-message", session, new JsonObject { ["messageId"] = "m-corrupt", ["body"] = "ask @reviewer" }));

        var close = Assert.Single(rig.Sockets.Closes(page));
        Assert.Equal((1011, "internal error"), (close.Code, close.Reason));
        Assert.Empty(rig.Rig.EffectsOf<InsertMessage>());
        Assert.Equal(0, rig.Count("SELECT COUNT(*) FROM messages WHERE id = 'm-corrupt'"));
        Assert.DoesNotContain("ack", rig.Sockets.SentTypes(page));
    }

    [Fact]
    public void UserMessage_SubagentReadFails_ClosesThePageWith1011AndStoresNoRowAndSendsNoAck()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var page = rig.Sockets.OpenPage(session);
        rig.Rig.Fail = effect => effect is ReadSubagentNames;

        rig.Sockets.Frame(page, SocketRig.Chat("user-message", session, new JsonObject { ["messageId"] = "m-fail", ["body"] = "@reviewer go" }));

        var close = Assert.Single(rig.Sockets.Closes(page));
        Assert.Equal((1011, "internal error"), (close.Code, close.Reason));
        Assert.Empty(rig.Rig.EffectsOf<InsertMessage>());
        Assert.Equal(0, rig.Count("SELECT COUNT(*) FROM messages WHERE id = 'm-fail'"));
        Assert.DoesNotContain("ack", rig.Sockets.SentTypes(page));
    }
}

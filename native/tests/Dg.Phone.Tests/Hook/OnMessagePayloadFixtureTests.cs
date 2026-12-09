using System.Text.Json;
using Dg.Phone.Hook;
using Dg.Phone.Store;

namespace Dg.Phone.Tests.Hook;

public sealed class OnMessagePayloadFixtureTests
{
    private const string File = "hook/payload.json";

    public static TheoryData<string> Names => PhoneFixtures.RowNames(File, "rows");

    [Theory]
    [MemberData(nameof(Names))]
    public async Task NotifyAsync_FixtureMessages_SendsTheStdinTheBunHookGets(string name)
    {
        var row = PhoneFixtures.Row(File, "rows", name);
        using var rig = new HookRig();
        Seed(rig, row);

        await rig.Runner.NotifyAsync();

        var root = PhoneFixtures.Load(File).RootElement.GetProperty("root").GetString()!;
        var separator = JsonEncodedText.Encode(Path.DirectorySeparatorChar.ToString()).ToString();
        var filesDir = JsonEncodedText.Encode(rig.Root).ToString() + separator + "files" + separator;
        Assert.Equal(
            [.. row.GetProperty("payloads").EnumerateArray().Select(p => p.GetString()!.Replace($"{root}/files/", filesDir, StringComparison.Ordinal))],
            rig.Command.Payloads
        );
        Assert.Equal(
            [.. row.GetProperty("unread").EnumerateArray().Select(static u => u.GetString()!)],
            [.. rig.Unread().Order(StringComparer.Ordinal)]
        );
    }

    private static void Seed(HookRig rig, JsonElement row)
    {
        foreach (var contact in row.GetProperty("contacts").EnumerateArray())
            PhoneStore.AddContact(
                rig.Db,
                new ContactRecord(contact.Text("npub"), contact.Text("handle"), [], "default", HookRig.Now, "accept", null, null, null)
            );
        foreach (var thread in row.GetProperty("threads").EnumerateArray())
            rig.Db.InsertThread(
                new ThreadRow(thread.Text("id"), thread.Text("handle"), thread.Text("subject"), "default", HookRig.Now, "listen")
            );
        foreach (var message in row.GetProperty("messages").EnumerateArray())
            rig.Db.AddMessage(
                new MessageWrite(
                    message.Text("id"),
                    message.TryGetProperty("direction", out var direction) ? direction.GetString()! : "in",
                    message.GetProperty("ts").GetInt64(),
                    message.Text("sender"),
                    message.Text("contact"),
                    message.Text("text"),
                    message.TryGetProperty("call", out var call) ? call.GetInt64() : 0,
                    ThreadId: Optional(message, "thread_id"),
                    File: Optional(message, "file"),
                    Ext: Optional(message, "ext"),
                    PeerExt: Optional(message, "peer_ext")
                )
            );
        foreach (var id in row.GetProperty("imageFetch").EnumerateArray())
            rig.Db.AddImageFetch(
                new ImageFetchWrite(
                    id.GetString()!,
                    new string('a', 2).PadRight(64, 'b'),
                    "default",
                    new string('c', 64),
                    new string('e', 64),
                    100,
                    new string('0', 64),
                    new string('0', 24),
                    HookRig.Now,
                    HookRig.Now + 1000
                )
            );
    }

    private static string? Optional(JsonElement element, string property) =>
        element.TryGetProperty(property, out var value) ? value.GetString() : null;
}

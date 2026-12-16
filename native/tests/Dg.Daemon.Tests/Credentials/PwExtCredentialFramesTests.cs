using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Credentials;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class PwExtCredentialFramesTests : IDisposable
{
    private const string Value = "fixture-pw-ext-value-5b13d9";
    private const string Site = "example.org";
    private const string Name = "login";
    private const string Stored = $"pw/{Site}/{Name}";

    private readonly CredentialsCliRig _rig = new();

    public void Dispose()
    {
        _rig.Dispose();
        SqliteConnection.ClearAllPools();
    }

    private JsonElement Ask(long socket, string type, JsonObject extra)
    {
        var requestId = $"pw-{Guid.NewGuid():N}";
        extra["requestId"] = requestId;
        _rig.Sockets.Frame(socket, SocketRig.Chat(type, _rig.Session, extra));
        _rig.Cli.Absorb();
        return _rig.Sockets.Sent(socket).Last(frame => frame.TryGetProperty("requestId", out var id) && id.GetString() == requestId);
    }

    private JsonElement Store(long socket, string site = Site, string name = Name, string value = Value, JsonObject? meta = null) =>
        Ask(socket, "pw-ext-credential-store", new JsonObject { ["site"] = site, ["name"] = name, ["value"] = value, ["meta"] = meta ?? new JsonObject() });

    private JsonElement Read(long socket, string site = Site, string name = Stored, bool check = false) =>
        Ask(socket, "pw-ext-credential-read", check ? new JsonObject { ["site"] = site, ["name"] = name, ["check"] = true } : new JsonObject { ["site"] = site, ["name"] = name });

    private long Extension() => _rig.Sockets.OpenExtension(_rig.Session);

    [Fact]
    public void Store_OnTheExtensionSocket_SavesUnderThePwNameAndTheReplyNeverHoldsTheValue()
    {
        var extension = Extension();

        var answer = Store(extension);

        Assert.Equal("pw-ext-credential-stored", answer.GetProperty("type").GetString());
        Assert.True(answer.GetProperty("ok").GetBoolean());
        Assert.Equal(Stored, answer.GetProperty("name").GetString());
        Assert.DoesNotContain(Value, answer.GetRawText());
        Assert.DoesNotContain(_rig.Rig.LogLines.Concat(_rig.Rig.Log), line => line.Contains(Value, StringComparison.Ordinal));
    }

    [Fact]
    public void Read_AfterAStore_ReturnsTheValueToTheExtensionOnly()
    {
        var extension = Extension();
        Store(extension);

        var answer = Read(extension);

        Assert.Equal("pw-ext-credential-value", answer.GetProperty("type").GetString());
        Assert.True(answer.GetProperty("ok").GetBoolean());
        Assert.Equal(Value, answer.GetProperty("value").GetString());
        Assert.False(CredentialsCliRig.Ok(_rig.Get(Stored)));
    }

    [Fact]
    public void Read_WithCheck_AnswersCheckedWithoutTheValue()
    {
        var extension = Extension();
        Store(extension);

        var answer = Read(extension, check: true);

        Assert.True(answer.GetProperty("ok").GetBoolean());
        Assert.True(answer.GetProperty("checked").GetBoolean());
        Assert.False(answer.TryGetProperty("value", out _));
    }

    [Fact]
    public void Read_OfAMissingName_AnswersTheNoStoredCredentialText()
    {
        var answer = Read(Extension(), name: "pw/example.org/absent");

        Assert.False(answer.GetProperty("ok").GetBoolean());
        Assert.Equal("No stored credential named pw/example.org/absent.", answer.GetProperty("error").GetString());
    }

    [Fact]
    public void Read_ForAnotherSite_IsRefusedUnlessTheMetaListsIt()
    {
        var extension = Extension();
        Store(extension);
        Store(extension, name: "shared", meta: new JsonObject { ["fillSites"] = "other.example, third.example" });

        var refused = Read(extension, site: "other.example");
        var listed = Read(extension, site: "third.example", name: $"pw/{Site}/shared");

        Assert.False(refused.GetProperty("ok").GetBoolean());
        Assert.Equal(
            $"{Stored} is for {Site} and may not be filled into other.example. A person lists extra sites with credentials set --meta fillSites=<domains>.",
            refused.GetProperty("error").GetString()
        );
        Assert.True(listed.GetProperty("ok").GetBoolean());
    }

    [Fact]
    public void StoreAndRead_OnAPageSocket_AreRefusedWithTheExtensionOnlyText()
    {
        var page = _rig.Sockets.OpenPage(_rig.Session);

        var store = Store(page);
        var read = Read(page);

        Assert.False(store.GetProperty("ok").GetBoolean());
        Assert.Equal("pw-ext-credential-store is accepted only on the extension socket", store.GetProperty("error").GetString());
        Assert.False(read.GetProperty("ok").GetBoolean());
        Assert.Equal("pw-ext-credential-read is accepted only on the extension socket", read.GetProperty("error").GetString());
    }
}

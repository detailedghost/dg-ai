using Dg.Phone.Direct.OptIn;
using Dg.Phone.Store;
using Dg.Phone.Tests.Receive;

namespace Dg.Phone.Tests.Direct.OptIn;

public sealed class DirectOptInTests : IDisposable
{
    private readonly ReceiveRig _rig = new();

    public void Dispose() => _rig.Dispose();

    [Theory]
    [InlineData(null)]
    [InlineData("[]")]
    [InlineData("null")]
    [InlineData("true")]
    [InlineData("\"npub1\"")]
    [InlineData("[1, null, \"not-an-npub\"]")]
    [InlineData("[\"broken")]
    public void Read_NoUsableList_OptsNothingIn(string? json)
    {
        if (json is not null)
            _rig.Db.SetJson(DirectOptIn.Setting, json);

        Assert.Empty(DirectOptIn.Read(_rig.Db));
    }

    [Fact]
    public void Read_ListWithAContactAndAStranger_KeepsTheContactOnly()
    {
        var alice = _rig.Befriend("alice");
        _rig.Db.SetJson(
            DirectOptIn.Setting,
            SettingsJson.Array([alice.Npub, Person.New().Npub, alice.Npub])
        );

        Assert.Equal([alice.Npub], DirectOptIn.Read(_rig.Db));
    }
}

using Dg.Phone.Direct.OptIn;
using Dg.Phone.Receive;
using Dg.Phone.Store;
using Dg.Phone.Tests.Receive;

namespace Dg.Phone.Tests.Direct.OptIn;

public sealed class ContactRemovalTests : IDisposable
{
    private readonly ReceiveRig _rig = new();

    public void Dispose() => _rig.Dispose();

    private void OptIn(params string[] npubs) =>
        _rig.Db.SetJson(DirectOptIn.Setting, SettingsJson.Array(npubs));

    private string? Setting() => _rig.Db.GetJson(DirectOptIn.Setting);

    private Person Imported(Person machine, string handle)
    {
        var agent = Person.New();
        PhoneStore.AddContact(
            _rig.Db,
            new ContactRecord(agent.Npub, handle, [_rig.Relay], "default", _rig.Now, "roster", null, machine.Npub, null)
        );
        return agent;
    }

    [Fact]
    public void RemoveContact_OptedInContact_LeavesTheOthersOptedIn()
    {
        var alice = _rig.Befriend("alice");
        var bob = _rig.Befriend("bob");
        OptIn(alice.Npub, bob.Npub);

        PhoneStore.RemoveContact(_rig.Db, "alice");

        Assert.Equal(SettingsJson.Array([bob.Npub]), Setting());
    }

    [Theory]
    [InlineData(null)]
    [InlineData("[\"broken")]
    [InlineData("[\"npub1other\"]")]
    public void RemoveContact_ContactThatIsNotInTheList_LeavesTheSettingAlone(string? json)
    {
        _rig.Befriend("alice");
        if (json is not null)
            _rig.Db.SetJson(DirectOptIn.Setting, json);

        PhoneStore.RemoveContact(_rig.Db, "alice");

        Assert.Null(PhoneStore.FindContactByHandle(_rig.Db, "alice"));
        Assert.Equal(json, Setting());
    }

    [Fact]
    public void RemoveContact_InATransactionThatFails_KeepsTheContactAndTheOptIn()
    {
        var alice = _rig.Befriend("alice");
        OptIn(alice.Npub);

        Assert.Throws<InvalidOperationException>(() =>
            _rig.Db.Transaction(() =>
            {
                _rig.Db.RemoveContact(alice.Npub);
                Assert.Equal("[]", Setting());
                throw new InvalidOperationException("stop");
            })
        );

        Assert.NotNull(PhoneStore.FindContactByHandle(_rig.Db, "alice"));
        Assert.Equal(SettingsJson.Array([alice.Npub]), Setting());
    }

    [Fact]
    public void ApplyAndClearMachine_ContactLeavesTheRoster_LosesItsOptIn()
    {
        var machine = _rig.Befriend("machine");
        var first = Imported(machine, "first");
        var second = Imported(machine, "second");
        OptIn(machine.Npub, first.Npub, second.Npub);

        RosterApply.Apply(_rig.Db, machine.Npub, [new RosterAgent("second", second.Npub, null)], _rig.Now, new HashSet<string>());
        Assert.Equal(SettingsJson.Array([machine.Npub, second.Npub]), Setting());

        RosterApply.ClearMachine(_rig.Db, "machine");
        Assert.Equal(SettingsJson.Array([machine.Npub]), Setting());
    }
}

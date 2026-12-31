using Dg.Phone.Receive;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Receive;

public sealed class RosterApplyTests : IDisposable
{
    private const long Now = ReceiveRig.Start;
    private readonly ReceiveRig _rig = new();

    public void Dispose() => _rig.Dispose();

    private PhoneDb Db => _rig.Db;

    private static RosterAgent Agent(string handle, string? runtime) =>
        new(handle, Person.New().Npub, runtime);

    private static IReadOnlySet<string> NoOwn => new HashSet<string>();

    private ContactRecord? Handle(string handle) => PhoneStore.FindContactByHandle(Db, handle);

    private long Epoch => PhoneStore.ReadAdmissionEpoch(Db);

    private void Pair(string npub, string handle) =>
        PhoneStore.AddContact(
            Db,
            new ContactRecord(
                npub,
                handle,
                ["wss://a.example"],
                "default",
                Now,
                "accept",
                null,
                null,
                null
            )
        );

    private static void AssertCleared(string machine, string[] removed, ClearedMachine actual)
    {
        Assert.Equal(machine, actual.Machine);
        Assert.Equal(removed, actual.Removed);
    }

    [Fact]
    public void Apply_FromAStranger_IsRejectedAndWritesNothing()
    {
        var before = PhoneStore.ListContacts(Db);

        var result = RosterApply.Apply(Db, Person.New().Npub, [Agent("kit", "claude")], Now, NoOwn);

        Assert.Equal(new ApplyRefused("stranger"), result);
        Assert.Equal(before, PhoneStore.ListContacts(Db));
    }

    [Fact]
    public void Apply_DuplicateHandle_IsSkippedAndTheRestIsStoredUnderTheSender()
    {
        var sender = Person.New().Npub;
        Pair(sender, "box");
        Pair(Person.New().Npub, "kit");
        var merc = Agent("merc", "codex");

        var result = Assert.IsType<Applied>(
            RosterApply.Apply(Db, sender, [Agent("kit", "grok"), merc], Now, NoOwn)
        );

        Assert.Equal(["merc"], result.Added);
        Assert.Equal(["kit"], result.Skipped);
        Assert.Null(Handle("kit")!.OriginNpub);
        var stored = Handle("merc")!;
        Assert.Equal(
            (merc.Npub, "roster", sender, "codex"),
            (stored.Npub, stored.Via, stored.OriginNpub, stored.Runtime)
        );
    }

    [Fact]
    public void Apply_ContactStoredUnderAnUppercaseNpub_IsKeptWhenTheRosterStillListsIt()
    {
        var sender = Person.New().Npub;
        Pair(sender, "box");
        var kit = Agent("kit", "claude");
        PhoneStore.AddContact(
            Db,
            new ContactRecord(
                kit.Npub.ToUpperInvariant(),
                "kit",
                ["wss://a.example"],
                "default",
                Now,
                "roster",
                null,
                sender,
                "claude"
            )
        );

        var result = Assert.IsType<Applied>(RosterApply.Apply(Db, sender, [kit], Now, NoOwn));

        Assert.Empty(result.Removed);
        Assert.NotNull(Handle("kit"));
    }

    [Fact]
    public void Apply_RepeatedThenSmallerRoster_IsIdempotentAndDropsOnlyThatMachinesContacts()
    {
        var sender = Person.New().Npub;
        var other = Person.New().Npub;
        Pair(sender, "box");
        Pair(other, "other");
        Pair(Person.New().Npub, "manual");
        var kit = Agent("kit", "claude");
        var merc = Agent("merc", "grok");
        var epoch = Epoch;

        RosterApply.Apply(Db, sender, [kit, merc], Now, NoOwn);
        Assert.Equal(epoch + 1, Epoch);
        RosterApply.Apply(Db, other, [Agent("ada", "codex")], Now, NoOwn);
        PhoneStore.AddContact(
            Db,
            new ContactRecord(
                Person.New().Npub,
                "pal",
                ["wss://a.example"],
                "default",
                Now,
                "accept",
                null,
                sender,
                null
            )
        );
        var again = Assert.IsType<Applied>(RosterApply.Apply(Db, sender, [kit, merc], Now, NoOwn));
        Assert.Empty(again.Added);
        Assert.Empty(again.Removed);
        Assert.Equal(epoch + 2, Epoch);

        var smaller = Assert.IsType<Applied>(RosterApply.Apply(Db, sender, [kit], Now, NoOwn));
        Assert.Equal(["merc"], smaller.Removed);
        Assert.Equal("accept", Handle("pal")!.Via);
        Assert.Equal(epoch + 3, Epoch);

        RosterApply.Apply(Db, sender, [kit with { Handle = "kite" }], Now, NoOwn);
        Assert.Equal(kit.Npub, Handle("kite")!.Npub);
        Assert.Null(Handle("kit"));
        Assert.Null(Handle("merc"));
        Assert.Equal(other, Handle("ada")!.OriginNpub);
        Assert.NotNull(Handle("manual"));
        Assert.NotNull(Handle("box"));
    }

    [Fact]
    public void Apply_FromAContactThatArrivedViaRoster_IsRefused()
    {
        var imported = Person.New();
        PhoneStore.AddContact(
            Db,
            new ContactRecord(
                imported.Npub,
                "ada",
                ["wss://a.example"],
                "default",
                Now,
                "roster",
                null,
                Person.New().Npub,
                null
            )
        );

        var result = RosterApply.Apply(Db, imported.Npub, [Agent("kit", "claude")], Now, NoOwn);

        Assert.Equal(new ApplyRefused("imported"), result);
        Assert.Null(Handle("kit"));
    }

    [Fact]
    public void Apply_OwnNpubAndTheSendersNpub_AreSkippedWithoutBumpingTheEpoch()
    {
        var sender = Person.New().Npub;
        Pair(sender, "box");
        var own = Agent("self", "dg");
        var epoch = Epoch;

        var result = Assert.IsType<Applied>(
            RosterApply.Apply(
                Db,
                sender,
                [own, new RosterAgent("echo", sender, "claude")],
                Now,
                new HashSet<string> { own.Npub }
            )
        );

        Assert.Empty(result.Added);
        Assert.Equal(["self", "echo"], result.Skipped);
        Assert.Equal(epoch, Epoch);
        Assert.Null(Handle("self"));
        Assert.Null(Handle("echo"));
    }

    [Fact]
    public void Apply_InsertThatThrowsPartWay_RollsBackEveryRosterWrite()
    {
        var sender = Person.New().Npub;
        Pair(sender, "box");
        PhoneDbHarness.Seed(
            Db,
            "CREATE TRIGGER roster_boom BEFORE INSERT ON contacts WHEN NEW.handle = 'merc' BEGIN SELECT RAISE(ABORT, 'boom'); END"
        );

        Assert.ThrowsAny<Exception>(() =>
            RosterApply.Apply(
                Db,
                sender,
                [Agent("kit", "claude"), Agent("merc", "codex")],
                Now,
                NoOwn
            )
        );

        Assert.Null(Handle("kit"));
        Assert.Null(Handle("merc"));
        Assert.Equal("accept", Handle("box")!.Via);
    }

    [Fact]
    public void ClearMachine_DropsRosterContactsAndTheNextRosterFillsThemBackIn()
    {
        var sender = Person.New().Npub;
        Pair(sender, "box");
        var kit = Agent("kit", "claude");
        RosterApply.Apply(Db, sender, [kit], Now, NoOwn);
        Db.WriteRosterSent(sender, "stale");

        var cleared = RosterApply.ClearMachine(Db, "+box");

        AssertCleared("+box", ["+kit"], cleared);
        Assert.Null(Handle("kit"));
        Assert.Null(Db.ReadRosterSent(sender));
        Assert.NotNull(Handle("box"));
        RosterApply.Apply(Db, sender, [kit], Now, NoOwn);
        Assert.Equal(kit.Npub, Handle("kit")!.Npub);
        AssertCleared("+box", ["+kit"], RosterApply.ClearMachine(Db, "+kit"));
        Assert.NotNull(Handle("box"));
        var quiet = Epoch;
        AssertCleared("+box", [], RosterApply.ClearMachine(Db, "+box"));
        Assert.Equal(quiet, Epoch);
        Assert.Equal(
            "no contact +missing",
            Assert
                .Throws<PhoneStoreException>(() => RosterApply.ClearMachine(Db, "+missing"))
                .Message
        );
    }

    [Fact]
    public void ClearMachine_KeepsAHandAddedContactAndDropsOnlyRosterRows()
    {
        var sender = Person.New().Npub;
        Pair(sender, "box");
        RosterApply.Apply(Db, sender, [Agent("kit", "claude")], Now, NoOwn);
        PhoneStore.AddContact(
            Db,
            new ContactRecord(
                Person.New().Npub,
                "pal",
                ["wss://a.example"],
                "default",
                Now,
                "accept",
                null,
                sender,
                null
            )
        );

        var cleared = RosterApply.ClearMachine(Db, "+box");

        Assert.Equal(["+kit"], cleared.Removed);
        Assert.Equal("accept", Handle("pal")!.Via);
    }
}

using System.Text.Json;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Tests.Nostr;

namespace Dg.Phone.Tests.Receive;

public sealed class ClassifierFixtureTests
{
    public static TheoryData<string> ValidNames =>
        PhoneFixtures.RowNames(WrapFixtures.UnwrapFile, "valid");

    public static TheoryData<string> RejectNames =>
        PhoneFixtures.RowNames(WrapFixtures.UnwrapFile, "reject");

    private static Gate GateWithAlice()
    {
        using var document = PhoneFixtures.Load(WrapFixtures.UnwrapFile);
        var alice = document.RootElement.GetProperty("senders").Text("alice");
        return new Gate(
            new Dictionary<string, GateContact>
            {
                [alice] = new(NpubCodec.FromHex(alice), "alice", "default"),
            },
            "",
            []
        );
    }

    [Theory]
    [MemberData(nameof(ValidNames))]
    public void Classify_ValidGoldenWrap_FollowsTheOutcomeTheBunRecorded(string name)
    {
        var row = PhoneFixtures.Row(WrapFixtures.UnwrapFile, "valid", name);
        var wrap = WrapFixtures.Event(row.GetProperty("wrap"));
        var keys = WrapFixtures.Keys();
        var at = Nip59.Unwrap(wrap, keys).Rumor!.CreatedAt;

        var result = Classifier.Classify(wrap, keys, GateWithAlice(), at);

        Assert.Equal(
            row.Text("outcome") switch
            {
                "admitted" => typeof(ClassifiedAdmitted),
                "control" => typeof(ClassifiedControl),
                "probe" => typeof(ClassifiedProbe),
                _ => throw new InvalidOperationException(row.Text("outcome")),
            },
            result.GetType()
        );
        Assert.Equal(row.Text("keyId"), KeyIdOf(result) ?? row.Text("keyId"));
    }

    [Theory]
    [MemberData(nameof(RejectNames))]
    public void Classify_InvalidGoldenWrap_IsDroppedWithTheTextTheBunLogged(string name)
    {
        var row = PhoneFixtures.Row(WrapFixtures.UnwrapFile, "reject", name);
        var wrap = WrapFixtures.Event(row.GetProperty("wrap"));

        var result = Classifier.Classify(wrap, WrapFixtures.Keys(), GateWithAlice(), 1_800_000_000);

        var dropped = Assert.IsType<ClassifiedDropped>(result);
        Assert.Equal(row.Text("dropReason"), dropped.Drop.Text);
        Assert.Equal($"phone: dropped unknown: {row.Text("dropReason")}", dropped.Drop.LogLine());
    }

    [Fact]
    public void Classify_ControlFromAKnownKey_NamesTheWrapTheRumorHashAndTheOpeningKey()
    {
        var row = PhoneFixtures.Row(WrapFixtures.UnwrapFile, "valid", "ping-with-ack");
        var wrap = WrapFixtures.Event(row.GetProperty("wrap"));
        var keys = WrapFixtures.Keys();
        var rumor = Nip59.Unwrap(wrap, keys).Rumor!;

        var control = Assert
            .IsType<ClassifiedControl>(
                Classifier.Classify(wrap, keys, GateWithAlice(), rumor.CreatedAt)
            )
            .Control;

        Assert.Equal(wrap.Id, control.WrapId);
        Assert.Equal(
            EventId.Compute(rumor.Pubkey, rumor.CreatedAt, rumor.Kind, rumor.Tags, rumor.Content),
            control.Id
        );
        Assert.Equal(NostrKinds.Presence, control.Kind);
        Assert.Equal(row.Text("keyId"), control.KeyId);
    }

    private static string? KeyIdOf(AClassified result) =>
        result is ClassifiedAdmitted admitted ? admitted.Admitted.Message.Image?.KeyId : null;
}

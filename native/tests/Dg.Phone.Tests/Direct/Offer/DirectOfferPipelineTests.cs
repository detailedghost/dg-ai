using System.Text.Json.Nodes;
using Dg.Phone.Direct.Offer;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Receive;

namespace Dg.Phone.Tests.Direct.Offer;

[Collection(StderrCaptureCollection.Name)]
public sealed class DirectOfferPipelineTests : IDisposable
{
    private const string DropLine = "phone: dropped unknown: not a chat message";

    private readonly Person _bob;
    private readonly ReceiveRig _rig;
    private readonly List<string> _logs = [];
    private readonly List<DirectOffer> _seen = [];

    public DirectOfferPipelineTests()
    {
        _bob = Person.Of(DirectFixtures.RecipientKey().Secret);
        _rig = new ReceiveRig(me: _bob);
        AddContact(DirectFixtures.Top("contact"));
    }

    private sealed class Recorder(List<DirectOffer> seen) : IDirectOffers
    {
        public void Offered(DirectOffer offer) => seen.Add(offer);
    }

    private void AddContact(string pub)
    {
        PhoneStore.AddContact(
            _rig.Db,
            new ContactRecord(NpubCodec.FromHex(pub), "alice", [_rig.Relay], "default", _rig.Now, "accept", null, null, null)
        );
        PhoneStore.BumpAdmissionEpoch(_rig.Db);
    }

    private InboxPipeline Pipeline(bool seam = true, bool toStderr = false) =>
        new(
            new InboxOptions
            {
                Db = _rig.Db,
                Time = _rig.Time,
                Presence = _rig.Presence,
                Log = toStderr ? null : _logs.Add,
                DirectOffers = seam ? new Recorder(_seen) : null,
            }
        );

    private static LiveVerdict Live(InboxPipeline pipeline, string name, long? now = null) =>
        pipeline.AdmitLive(
            DirectFixtures.WrapEvent(name),
            [DirectFixtures.RecipientKey()],
            now ?? DirectFixtures.RumorAt(name)
        );

    private string Tables() => TableDump.Fixture(_rig.Db).ToJsonString();

    [Theory]
    [InlineData("offer")]
    [InlineData("answer")]
    [InlineData("close")]
    public void AdmitLive_ValidBody_ReachesTheSeamAndChangesNoTable(string name)
    {
        var pipeline = Pipeline();
        var before = Tables();

        var verdict = Live(pipeline, name);

        Assert.Equal(LiveVerdict.Known, verdict);
        Assert.Equal(before, Tables());
        Assert.Empty(_logs);
        var offer = Assert.Single(_seen);
        Assert.Equal(DirectFixtures.Top("contact"), offer.From);
        Assert.Equal(DirectBodyCodec.Parse(DirectFixtures.Body(name)).Body!.Sid, offer.Body.Sid);
    }

    [Fact]
    public void AdmitLive_NoSeam_DropsTheWrapWithTheOldLineAndChangesNoTable()
    {
        var pipeline = Pipeline(seam: false);
        var before = Tables();

        var verdict = Live(pipeline, "offer");

        Assert.Equal(LiveVerdict.Stranger, verdict);
        Assert.Equal(before, Tables());
        Assert.Equal([DropLine], _logs);
        Assert.Empty(_seen);
    }

    [Fact]
    public void AdmitLive_NoSeam_ReplayedWrap_LogsTheDropLineOnce()
    {
        var pipeline = Pipeline(seam: false);

        Live(pipeline, "offer");
        Live(pipeline, "offer");

        Assert.Equal(DropLine, Assert.Single(_logs));
    }

    [Fact]
    public void AdmitLive_OfferInAnEphemeralWrap_IsDropped()
    {
        var verdict = Live(Pipeline(), "offer-ephemeral");

        Assert.Equal(LiveVerdict.Stranger, verdict);
        Assert.Empty(_seen);
        Assert.Equal([DropLine], _logs);
    }

    [Fact]
    public void AdmitLive_SignerThatIsNotAContact_IsDropped()
    {
        var verdict = Live(Pipeline(), "offer-stranger");

        Assert.Equal(LiveVerdict.Stranger, verdict);
        Assert.Empty(_seen);
    }

    [Fact]
    public void AdmitLive_ContactAddedWithoutAnEpochBump_IsStillAdmitted()
    {
        using var rig = new ReceiveRig(me: _bob);
        var pipeline = new InboxPipeline(
            new InboxOptions
            {
                Db = rig.Db,
                Time = rig.Time,
                Presence = rig.Presence,
                Log = _logs.Add,
                DirectOffers = new Recorder(_seen),
            }
        );
        var contact = DirectFixtures.Top("contact");
        PhoneStore.AddContact(
            rig.Db,
            new ContactRecord(NpubCodec.FromHex(contact), "alice", [rig.Relay], "default", rig.Now, "accept", null, null, null)
        );

        Assert.Equal(LiveVerdict.Known, Live(pipeline, "offer"));
        Assert.Single(_seen);
    }

    [Fact]
    public void AdmitLive_ContactRemovedWithoutAnEpochBump_IsDropped()
    {
        var pipeline = Pipeline();
        _rig.Db.RemoveContact(NpubCodec.FromHex(DirectFixtures.Top("contact")));

        var verdict = Live(pipeline, "offer");

        Assert.Equal(LiveVerdict.Stranger, verdict);
        Assert.Empty(_seen);
        Assert.Equal([DropLine], _logs);
    }

    [Fact]
    public void AdmitLive_SixMinutesOld_IsDropped()
    {
        var verdict = Live(Pipeline(), "offer", DirectFixtures.RumorAt("offer") + 360);

        Assert.Equal(LiveVerdict.Known, verdict);
        Assert.Empty(_seen);
    }

    [Fact]
    public void AdmitLive_SameWrapTwice_IsDroppedTheSecondTime()
    {
        var pipeline = Pipeline();

        Live(pipeline, "offer");
        Live(pipeline, "offer");

        Assert.Single(_seen);
    }

    [Fact]
    public void AdmitLive_SameSidInANewRumor_IsDropped()
    {
        var pipeline = Pipeline();

        Live(pipeline, "offer");
        Live(pipeline, "offer-again");

        Assert.Single(_seen);
    }

    [Fact]
    public void AdmitLive_UnknownVersion_ChangesNothingAndLogsOnlyTheDropLine()
    {
        var pipeline = Pipeline();
        var before = Tables();

        Live(pipeline, "offer-v2");

        Assert.Empty(_seen);
        Assert.Equal(before, Tables());
        Assert.Equal([DropLine], _logs);
    }

    [Fact]
    public void AdmitLive_EveryCase_LogsNoOfferField()
    {
        var pipeline = Pipeline();
        foreach (var name in new[] { "offer", "offer-again", "offer-v2", "offer-ephemeral", "offer-stranger", "answer", "close" })
            Live(pipeline, name);
        var fields = DirectBodyCodec.Parse(DirectFixtures.Body("offer")).Body!;

        var text = string.Join('\n', _logs);

        Assert.DoesNotContain(fields.Sid, text);
        Assert.DoesNotContain(fields.Fp, text);
        Assert.DoesNotContain("10.0.0.5", text);
        Assert.DoesNotContain("dg-direct", text);
    }

    [Fact]
    public void AdmitLive_EveryCase_WritesNoOfferFieldToStderr()
    {
        if (!StderrCapture.IsSupported)
            return;
        using var capture = StderrCapture.Start();
        var pipeline = Pipeline(toStderr: true);
        foreach (var name in new[] { "offer", "offer-again", "offer-v2", "offer-ephemeral", "offer-stranger", "answer", "close" })
            Live(pipeline, name);
        var fields = DirectBodyCodec.Parse(DirectFixtures.Body("offer")).Body!;

        var text = capture.Read();

        Assert.Contains("phone: dropped unknown: not a chat message", text);
        Assert.DoesNotContain(fields.Sid, text);
        Assert.DoesNotContain(fields.Fp, text);
        Assert.DoesNotContain("10.0.0.5", text);
        Assert.DoesNotContain("dg-direct", text);
    }

    [Fact]
    public void Classify_GoldenOffer_IsADirectOfferThatNamesTheContactFlagAndTheWrapKind()
    {
        var wrap = DirectFixtures.WrapEvent("offer");
        var keys = new[] { DirectFixtures.RecipientKey() };
        var contact = DirectFixtures.Top("contact");
        var gate = new Gate(
            new Dictionary<string, GateContact> { [contact] = new(NpubCodec.FromHex(contact), "alice", "default") },
            "",
            []
        );

        var known = Assert.IsType<ClassifiedDirectOffer>(Classifier.Classify(wrap, keys, gate, 0)).Offer;
        var stranger = Assert.IsType<ClassifiedDirectOffer>(
            Classifier.Classify(wrap, keys, gate with { Contacts = new Dictionary<string, GateContact>() }, 0)
        ).Offer;

        Assert.True(known.FromContact);
        Assert.False(stranger.FromContact);
        Assert.Equal(NostrKinds.GiftWrap, known.WrapKind);
        Assert.Equal(wrap.Id, known.WrapId);
        Assert.Equal("default", known.KeyId);
    }

    [Fact]
    public void Classify_GoldenOfferInAnEphemeralWrap_IsDroppedByTheClassifier()
    {
        var result = Classifier.Classify(
            DirectFixtures.WrapEvent("offer-ephemeral"),
            [DirectFixtures.RecipientKey()],
            new Gate(new Dictionary<string, GateContact>(), "", []),
            0
        );

        Assert.IsType<ClassifiedDropped>(result);
    }

    public void Dispose() => _rig.Dispose();
}

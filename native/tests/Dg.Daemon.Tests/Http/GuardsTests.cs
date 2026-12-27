using Dg.Core.Credentials;
using Dg.Daemon.Sessions;

namespace Dg.Daemon.Tests.Http;

public sealed class GuardsTests
{
    private const int Port = 4100;
    private const string Owner = "owner-token-guards-0001";
    private const string Extension = "moz-extension://aaaa";

    private static MessageFacts Facts(string? pinned = null, string? owner = Owner) =>
        new(TestStates.Epoch) { OwnerToken = owner is null ? null : new Secret(owner), PinnedOrigin = pinned };

    private static DaemonRequest Head(params (string Name, string Value)[] headers) => Heads.Of("POST", "/x", "", headers);

    private static void AssertRefusal(DaemonResponse? response, int status, string text, bool noSniff)
    {
        Assert.NotNull(response);
        Assert.Equal(status, response.Status);
        Assert.Equal(text, Heads.Text(response));
        Assert.Equal(noSniff, response.NoSniff);
    }

    [Theory]
    [InlineData("127.0.0.1:4100")]
    [InlineData("localhost:4100")]
    [InlineData("LOCALHOST:4100")]
    [InlineData("[::1]:4100")]
    [InlineData("  127.0.0.1:4100  ")]
    public void RequireLoopbackHost_LoopbackAuthority_Passes(string host)
    {
        Assert.Null(Guards.RequireLoopbackHost(Head(("Host", host)), Port));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("evil.example:4100")]
    [InlineData("127.0.0.1:4101")]
    [InlineData("127.0.0.1")]
    public void RequireLoopbackHost_AnythingElse_Gives400WithTheBunTextAndNoNoSniff(string? host)
    {
        var head = host is null ? Head() : Head(("Host", host));

        AssertRefusal(Guards.RequireLoopbackHost(head, Port), 400, "refused: Host header is not the loopback authority", noSniff: false);
    }

    [Fact]
    public void HasOwnerCredential_MatchingHeader_IsTrue()
    {
        Assert.True(Guards.HasOwnerCredential(Head(("X-Dg-Owner-Token", Owner)), Facts()));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("wrong-owner-token-guards-0001")]
    [InlineData("owner-token-guards-000")]
    [InlineData("owner-token-guards-00011")]
    public void HasOwnerCredential_MissingOrWrongHeader_IsFalse(string? presented)
    {
        var head = presented is null ? Head() : Head(("X-Dg-Owner-Token", presented));

        Assert.False(Guards.HasOwnerCredential(head, Facts()));
    }

    [Fact]
    public void HasOwnerCredential_NoOwnerTokenOnTheMachine_IsFalseEvenForAnEmptyHeader()
    {
        Assert.False(Guards.HasOwnerCredential(Head(("X-Dg-Owner-Token", "")), Facts(owner: null)));
        Assert.False(Guards.HasOwnerCredential(Head(("X-Dg-Owner-Token", Owner)), Facts(owner: null)));
    }

    [Fact]
    public void RequireOwnerCredential_Missing_Gives401RefusedWithNoSniff()
    {
        AssertRefusal(Guards.RequireOwnerCredential(Head(), Facts()), 401, "refused", noSniff: true);
        Assert.Null(Guards.RequireOwnerCredential(Head(("X-Dg-Owner-Token", Owner)), Facts()));
    }

    [Fact]
    public void RequireExtensionOrigin_NoOrigin_Gives400WithTheExtensionText()
    {
        AssertRefusal(Guards.RequireExtensionOrigin(Head(), Facts()), 400, "refused: requires the DeeGee extension Origin", noSniff: true);
    }

    [Theory]
    [InlineData("https://evil.example")]
    [InlineData("chrome-extension://not-the-shipped-id")]
    public void RequireExtensionOrigin_UntrustedOrigin_Gives400WithTheExtensionText(string origin)
    {
        AssertRefusal(
            Guards.RequireExtensionOrigin(Head(("Origin", origin)), Facts()),
            400,
            "refused: requires the DeeGee extension Origin",
            noSniff: true
        );
    }

    [Fact]
    public void RequireExtensionOrigin_TrustedAndNoPin_Passes()
    {
        Assert.Null(Guards.RequireExtensionOrigin(Head(("Origin", Extension)), Facts()));
        Assert.Null(Guards.RequireExtensionOrigin(Head(("Origin", Origin.ChromeExtensionOrigin)), Facts()));
    }

    [Fact]
    public void RequireExtensionOrigin_PinnedToAnotherOrigin_Gives400WithTheClearHint()
    {
        var response = Guards.RequireExtensionOrigin(Head(("Origin", Extension)), Facts(pinned: "moz-extension://bbbb"));

        AssertRefusal(
            response,
            400,
            "refused: Origin does not match the pinned extension origin — if the extension moved (e.g. an unpacked reload from a new path), run `dg daemon origin clear` and reconnect",
            noSniff: true
        );
    }

    [Fact]
    public void RequireExtensionOrigin_PinnedToTheSameOrigin_Passes()
    {
        Assert.Null(Guards.RequireExtensionOrigin(Head(("Origin", Extension)), Facts(pinned: Extension)));
    }

    [Fact]
    public void RequirePinnedExtensionOrigin_NothingPinned_Gives400()
    {
        AssertRefusal(
            Guards.RequirePinnedExtensionOrigin(Head(("Origin", Extension)), Facts()),
            400,
            "refused: no authenticated extension origin is pinned",
            noSniff: true
        );
    }

    [Fact]
    public void RequirePinnedExtensionOrigin_PinnedAndNoOrigin_Gives403Refused()
    {
        AssertRefusal(Guards.RequirePinnedExtensionOrigin(Head(), Facts(pinned: Extension)), 403, "refused", noSniff: true);
    }

    [Theory]
    [InlineData("moz-extension://bbbb")]
    [InlineData("https://evil.example")]
    public void RequirePinnedExtensionOrigin_OtherOrigin_Gives400(string origin)
    {
        AssertRefusal(
            Guards.RequirePinnedExtensionOrigin(Head(("Origin", origin)), Facts(pinned: Extension)),
            400,
            "refused: Origin does not match a pinned extension origin",
            noSniff: true
        );
    }

    [Fact]
    public void RequirePinnedExtensionOrigin_PinnedOrigin_Passes()
    {
        Assert.Null(Guards.RequirePinnedExtensionOrigin(Head(("Origin", Extension)), Facts(pinned: Extension)));
    }

    [Fact]
    public void RefuseForeignOrigin_WithAnOrigin_NeedsTheExtensionGateAndTheCredential()
    {
        AssertRefusal(
            Guards.RefuseForeignOrigin(Head(("Origin", "https://evil.example")), Facts(), hasCredential: true),
            400,
            "refused: requires the DeeGee extension Origin",
            noSniff: true
        );
        AssertRefusal(Guards.RefuseForeignOrigin(Head(("Origin", Extension)), Facts(), hasCredential: false), 403, "refused", noSniff: true);
        Assert.Null(Guards.RefuseForeignOrigin(Head(("Origin", Extension)), Facts(), hasCredential: true));
    }

    [Fact]
    public void RefuseForeignOrigin_NoOrigin_PassesOnlyWithACredential()
    {
        Assert.Null(Guards.RefuseForeignOrigin(Head(), Facts(), hasCredential: true));
        AssertRefusal(Guards.RefuseForeignOrigin(Head(), Facts(), hasCredential: false), 403, "refused", noSniff: true);
    }

    [Fact]
    public void RequireLocalOrPinnedOrigin_LocalPageClaim_UsesTheLiveTokensOfTheRegistry()
    {
        var rig = new SessionRig();
        var token = rig.StartSession().Token.Reveal();
        var sessions = rig.State.Sessions;
        var local = $"http://127.0.0.1:{Port}";

        Assert.Null(Guards.RequireLocalOrPinnedOrigin(Head(("Origin", local), ("Authorization", $"Bearer {token}")), Facts(), Port, sessions));
        AssertRefusal(
            Guards.RequireLocalOrPinnedOrigin(Head(("Origin", local), ("Authorization", "Bearer stale")), Facts(), Port, sessions),
            403,
            "refused",
            noSniff: true
        );
    }

    [Fact]
    public void RequireLocalOrPinnedOrigin_NoLocalPageClaim_FallsBackToThePinnedExtensionGate()
    {
        var sessions = SessionsState.Empty;

        Assert.Null(Guards.RequireLocalOrPinnedOrigin(Head(("Origin", Extension)), Facts(pinned: Extension), Port, sessions));
        AssertRefusal(
            Guards.RequireLocalOrPinnedOrigin(Head(), Facts(pinned: Extension), Port, sessions),
            403,
            "refused",
            noSniff: true
        );
    }

    [Fact]
    public void Guards_GarbageInput_NeverThrow()
    {
        var head = Head(("Origin", "::::"), ("Host", "\u0000"), ("X-Dg-Owner-Token", new string('x', 10_000)), ("Authorization", "Bearer "));

        var thrown = Record.Exception(() =>
        {
            Guards.RequireLoopbackHost(head, Port);
            Guards.HasOwnerCredential(head, Facts());
            Guards.RequireOwnerCredential(head, Facts());
            Guards.RequireExtensionOrigin(head, Facts(pinned: "also ::::"));
            Guards.RequirePinnedExtensionOrigin(head, Facts(pinned: "also ::::"));
            Guards.RefuseForeignOrigin(head, Facts(), hasCredential: false);
            Guards.RequireLocalOrPinnedOrigin(head, Facts(), Port, SessionsState.Empty);
        });

        Assert.Null(thrown);
    }

    public static TheoryData<string> OddValues() =>
        new()
        {
            "",
            "   ",
            new string('a', 100_000),
            "\u00e9\u00e8\u00ea",
            "\uff11\uff12\uff17.0.0.1:\uff14\uff11\uff10\uff10",
            "http://\u4f8b\u3048.jp:4100",
            "\ud800",
            "\ud83d\ude00",
            "a\0b",
            "\u202e127.0.0.1:4100",
        };

    [Theory]
    [MemberData(nameof(OddValues))]
    public void Guards_OddHostOriginAndOwnerValues_NeverThrowAndNeverPassAForeignValue(string odd)
    {
        var head = Head(("Host", odd), ("Origin", odd), ("X-Dg-Owner-Token", odd), ("Authorization", $"Bearer {odd}"));
        var facts = Facts(pinned: odd);
        var results = new List<DaemonResponse?>();

        var thrown = Record.Exception(() =>
        {
            results.Add(Guards.RequireLoopbackHost(head, Port));
            results.Add(Guards.RequireOwnerCredential(head, facts));
            results.Add(Guards.RequireExtensionOrigin(head, facts));
            results.Add(Guards.RequirePinnedExtensionOrigin(head, facts));
            results.Add(Guards.RefuseForeignOrigin(head, facts, hasCredential: false));
            results.Add(Guards.RequireLocalOrPinnedOrigin(head, facts, Port, SessionsState.Empty));
            Assert.False(Guards.HasOwnerCredential(head, facts));
            Assert.False(Origin.IsLocalPageOrigin(odd, Port));
        });

        Assert.Null(thrown);
        Assert.All(results, response => Assert.NotNull(response));
        Assert.Equal(400, results[0]!.Status);
    }

    [Theory]
    [MemberData(nameof(OddValues))]
    public void HasOwnerCredential_OddPresentedValue_IsFalseAndAnOddExpectedValueOnlyMatchesItself(string odd)
    {
        Assert.False(Guards.HasOwnerCredential(Head(("X-Dg-Owner-Token", odd)), Facts()));
        Assert.Equal(odd.Length > 0, Guards.HasOwnerCredential(Head(("X-Dg-Owner-Token", odd)), Facts(owner: odd)));
    }

    [Theory]
    [InlineData("owner-token-guards-0001\0")]
    [InlineData("\0owner-token-guards-0001")]
    [InlineData("owner-token-guards-0001 ")]
    [InlineData("owner-token-guards-0001owner-token-guards-0001")]
    [InlineData("o")]
    public void HasOwnerCredential_PresentedTokenOfAnotherLength_IsFalseEvenWhenPaddingWouldMakeThemEqual(string presented)
    {
        Assert.False(Guards.HasOwnerCredential(Head(("X-Dg-Owner-Token", presented)), Facts()));
    }

    [Fact]
    public void RequireOwnerCredential_WrongTokenOfEveryLength_Gives401AndTheMatchingOneStillPasses()
    {
        for (var length = 0; length <= Owner.Length + 3; length++)
        {
            var presented = new string('o', length);
            var response = Guards.RequireOwnerCredential(Head(("X-Dg-Owner-Token", presented)), Facts());
            AssertRefusal(response, 401, "refused", noSniff: true);
        }
        Assert.Null(Guards.RequireOwnerCredential(Head(("X-Dg-Owner-Token", Owner)), Facts()));
    }
}

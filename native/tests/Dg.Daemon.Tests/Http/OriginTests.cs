using Dg.Daemon.Config;

namespace Dg.Daemon.Tests.Http;

public sealed class OriginTests : IDisposable
{
    private const int Port = 47823;
    private static readonly string LocalOrigin = $"http://127.0.0.1:{Port}";
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-origin-").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private string ConfigPath => Path.Combine(_dir, "config.json");

    [Fact]
    public void Get_FreshInstall_HasNothingPinnedAndAdmitsAnyOrigin()
    {
        Assert.Null(OriginPin.Get(ConfigPath));
        Assert.True(OriginPin.Check(ConfigPath, "moz-extension://aaaa"));
    }

    [Fact]
    public void PinIfUnset_FirstOrigin_IsPinnedAndALaterMismatchIsRefused()
    {
        OriginPin.PinIfUnset(ConfigPath, "moz-extension://aaaa");

        Assert.Equal("moz-extension://aaaa", OriginPin.Get(ConfigPath));
        Assert.True(OriginPin.Check(ConfigPath, "moz-extension://aaaa"));
        Assert.False(OriginPin.Check(ConfigPath, "moz-extension://bbbb"));
    }

    [Fact]
    public void PinIfUnset_ExistingPin_IsNeverOverwritten()
    {
        OriginPin.PinIfUnset(ConfigPath, "moz-extension://aaaa");
        OriginPin.PinIfUnset(ConfigPath, "moz-extension://bbbb");

        Assert.Equal("moz-extension://aaaa", OriginPin.Get(ConfigPath));
    }

    [Fact]
    public void Clear_RemovesThePinSoANewOriginCanPin()
    {
        OriginPin.PinIfUnset(ConfigPath, "moz-extension://aaaa");

        OriginPin.Clear(ConfigPath);

        Assert.Null(OriginPin.Get(ConfigPath));
        Assert.True(OriginPin.Check(ConfigPath, "moz-extension://bbbb"));
        OriginPin.PinIfUnset(ConfigPath, "moz-extension://bbbb");
        Assert.Equal("moz-extension://bbbb", OriginPin.Get(ConfigPath));
    }

    [Fact]
    public void Clear_ConfigWithNoPin_IsAHarmlessNoOp()
    {
        OriginPin.Clear(ConfigPath);

        Assert.Null(OriginPin.Get(ConfigPath));
    }

    [Fact]
    public void Get_StaleChromePin_IsRewrittenToTheShippedExtensionOrigin()
    {
        File.WriteAllText(ConfigPath, """{"pinnedOrigin":"chrome-extension://stale-unpacked-id","keep":1}""");

        var pinned = OriginPin.Get(ConfigPath);

        Assert.Equal(Origin.ChromeExtensionOrigin, pinned);
        var config = ConfigStore.ReadStrict(ConfigPath);
        Assert.Equal(Origin.ChromeExtensionOrigin, config.At("pinnedOrigin").AsString());
        Assert.Equal(1, config.At("keep").AsNumber());
    }

    [Fact]
    public void Get_NonStringPin_IsTreatedAsUnpinned()
    {
        File.WriteAllText(ConfigPath, """{"pinnedOrigin":7}""");

        Assert.Null(OriginPin.Get(ConfigPath));
    }

    [Theory]
    [InlineData("http://127.0.0.1:47823", true)]
    [InlineData("http://localhost:47823", true)]
    [InlineData("http://127.0.0.1:47824", false)]
    [InlineData("http://localhost:47824", false)]
    [InlineData("http://127.0.0.1", false)]
    [InlineData(null, false)]
    [InlineData("not a url", false)]
    [InlineData("https://127.0.0.1:47823", false)]
    [InlineData("http://evil.example:47823", false)]
    [InlineData("http://127.0.0.1.evil.example:47823", false)]
    [InlineData("moz-extension://aaaa", false)]
    public void IsLocalPageOrigin_DecidesLikeBun(string? origin, bool expected)
    {
        Assert.Equal(expected, Origin.IsLocalPageOrigin(origin, Port));
    }

    [Theory]
    [InlineData("chrome-extension://abc", true)]
    [InlineData("moz-extension://abc", true)]
    [InlineData("safari-web-extension://abc", true)]
    [InlineData("https://abc", false)]
    [InlineData("extension://abc", false)]
    [InlineData("not a url", false)]
    [InlineData(null, false)]
    public void IsExtensionOrigin_AcceptsTheExtensionSchemesOnly(string? origin, bool expected)
    {
        Assert.Equal(expected, Origin.IsExtensionOrigin(origin));
    }

    [Theory]
    [InlineData("moz-extension://anything", true)]
    [InlineData("chrome-extension://other-id", false)]
    [InlineData(null, false)]
    [InlineData("https://evil.example", false)]
    public void IsTrustedExtensionOrigin_PinsChromeToTheShippedId(string? origin, bool expected)
    {
        Assert.Equal(expected, Origin.IsTrustedExtensionOrigin(origin));
        Assert.True(Origin.IsTrustedExtensionOrigin(Origin.ChromeExtensionOrigin));
    }

    [Theory]
    [InlineData("http://evil.example", true)]
    [InlineData("https://evil.example", true)]
    [InlineData("moz-extension://aaaa", false)]
    [InlineData("nonsense", false)]
    [InlineData(null, false)]
    public void IsBrowserOrigin_IsHttpAndHttpsOnly(string? origin, bool expected)
    {
        Assert.Equal(expected, Origin.IsBrowserOrigin(origin));
    }

    private static DaemonResponse? Gate(
        (string Name, string Value)[] headers,
        string query = "",
        string path = "/overwatch",
        Func<string, bool>? live = null,
        List<string>? seen = null
    ) =>
        Origin.RequireLocalPageOrigin(
            Heads.Of("GET", path, query, headers),
            Port,
            token =>
            {
                seen?.Add(token);
                return (live ?? (static t => t == "good"))(token);
            }
        );

    private static void AssertRefused(DaemonResponse? result, int status)
    {
        Assert.NotNull(result);
        Assert.Equal(status, result.Status);
        Assert.True(result.NoSniff);
        Assert.Equal("refused", Heads.Text(result));
    }

    [Fact]
    public void RequireLocalPageOrigin_BearerAndQueryTokens_TheBearerWins()
    {
        var seen = new List<string>();

        var result = Gate([("Origin", LocalOrigin), ("Authorization", "Bearer good")], "token=bad", "/ws", seen: seen);

        Assert.Null(result);
        Assert.Equal(["good"], seen);
    }

    [Fact]
    public void RequireLocalPageOrigin_QueryOnlyTokenOnTheWebSocketPath_Passes()
    {
        Assert.Null(Gate([("Origin", LocalOrigin)], "token=good", "/ws"));
    }

    [Fact]
    public void RequireLocalPageOrigin_QueryOnlyTokenOnAFetchRoute_Gives403WithoutAskingAboutTheToken()
    {
        var seen = new List<string>();

        AssertRefused(Gate([("Origin", LocalOrigin)], "token=good", seen: seen), 403);

        Assert.Empty(seen);
    }

    [Fact]
    public void RequireLocalPageOrigin_NoOriginAndALiveToken_Passes()
    {
        Assert.Null(Gate([("Authorization", "Bearer good")]));
    }

    [Fact]
    public void RequireLocalPageOrigin_EmptyBearerToken_Gives403()
    {
        AssertRefused(Gate([("Origin", LocalOrigin), ("Authorization", "Bearer ")]), 403);
    }

    [Fact]
    public void RequireLocalPageOrigin_NonBearerAuthorization_FallsBackToTheQuery()
    {
        var seen = new List<string>();

        var result = Gate([("Origin", LocalOrigin), ("Authorization", "Basic good")], "token=good", "/ws", seen: seen);

        Assert.Null(result);
        Assert.Equal(["good"], seen);
    }

    [Fact]
    public void RequireLocalPageOrigin_NoToken_Gives403()
    {
        AssertRefused(Gate([("Origin", LocalOrigin)]), 403);
    }

    [Fact]
    public void RequireLocalPageOrigin_StaleToken_Gives403()
    {
        AssertRefused(Gate([("Origin", LocalOrigin), ("Authorization", "Bearer stale")]), 403);
    }

    [Theory]
    [InlineData("https://evil.example")]
    [InlineData("http://127.0.0.1:47824")]
    public void RequireLocalPageOrigin_ForeignOrigin_Gives400WithoutAskingAboutTheToken(string origin)
    {
        var seen = new List<string>();

        AssertRefused(Gate([("Origin", origin), ("Authorization", "Bearer good")], seen: seen), 400);

        Assert.Empty(seen);
    }

    [Theory]
    [InlineData("Bearer abc", "abc")]
    [InlineData("Bearer ", "")]
    [InlineData("bearer abc", null)]
    [InlineData("Basic abc", null)]
    public void BearerToken_ReadsOnlyTheBearerPrefixWithItsCase(string header, string? expected)
    {
        Assert.Equal(expected, Origin.BearerToken(Heads.Of("GET", "/x", "", ("Authorization", header))));
    }

    [Fact]
    public void ClaimsLocalPage_NoOrigin_NeedsAPresentedToken()
    {
        Assert.True(Origin.ClaimsLocalPage(Heads.Of("POST", "/attach", "", ("Authorization", "Bearer t")), Port));
        Assert.False(Origin.ClaimsLocalPage(Heads.Of("POST", "/attach"), Port));
        Assert.True(Origin.ClaimsLocalPage(Heads.Of("POST", "/attach", "", ("Origin", LocalOrigin)), Port));
        Assert.False(Origin.ClaimsLocalPage(Heads.Of("POST", "/attach", "", ("Origin", "https://evil.example")), Port));
    }
}

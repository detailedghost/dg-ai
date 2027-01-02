using System.Text.RegularExpressions;

namespace Dg.Daemon.Tests.State;

public sealed partial class RootReducerTests
{
    private sealed record UnknownMessage : IDaemonMessage;

    private static readonly Regex[] ReducerBans =
    [
        new(@"\bTimeProvider\b"), new(@"\bDateTime(Offset)?\.(Now|UtcNow|Today)"), new(@"\bStopwatch\b"),
        new(@"\bEnvironment\."), new(@"\bRandom\.(Shared|Next)|new Random\b|RandomNumberGenerator|IRandomSource"),
        new(@"Guid\.NewGuid"), new(@"\bFile\."), new(@"\bDirectory\."), new(@"System\.Net"),
        new(@"Microsoft\.Data\.Sqlite"), new(@"Task\.Delay"), new(@"System\.Diagnostics"),
    ];

    public static TheoryData<IDaemonMessage> RepresentativeMessages =>
        new()
        {
            new Started(),
            new ShutdownRequested("SIGTERM"),
            TestStates.Get(1, "/healthz", TestStates.Loopback(4100)),
            TestStates.Get(2, "/status", TestStates.Loopback(4100)),
            TestStates.Get(3, "/other", "evil.example"),
            new HttpClientAborted(9),
        };

    [Theory]
    [MemberData(nameof(RepresentativeMessages))]
    public void Reduce_SameStateMessageAndFacts_GivesStructurallyEqualResults(IDaemonMessage message)
    {
        var state = TestStates.Start();
        var facts = TestStates.Facts();

        var first = RootReducer.Reduce(state, message, facts);
        var second = RootReducer.Reduce(state, message, facts);

        Assert.True(StructuralComparer.AreEqual(first.State, second.State));
        Assert.True(StructuralComparer.AreEqual(first.Effects, second.Effects));
    }

    [Fact]
    public void Reduce_MessageWithNoCase_ThrowsNamedUnhandledMessageError()
    {
        var failure = Assert.ThrowsAny<Exception>(() =>
            RootReducer.Reduce(TestStates.Start(), new UnknownMessage(), TestStates.Facts())
        );

        Assert.Contains("unhandled message", failure.Message, StringComparison.Ordinal);
        Assert.Contains(nameof(UnknownMessage), failure.Message, StringComparison.Ordinal);
    }

    private sealed record Ping : IDaemonMessage;

    private sealed record Tag(string Text, int Port) : IDaemonEffect;

    private static AreaReducer Area(string name, Func<IDaemonMessage, bool> handles, int bump, params string[] tags) =>
        new(
            name,
            handles,
            (state, _, _) =>
                new ReduceResult(
                    state with { Identity = state.Identity with { Port = state.Identity.Port + bump } },
                    [.. tags.Select(text => new Tag(text, state.Identity.Port))]
                )
        );

    private static AreaReducer Skipped() => Area("skipped", _ => false, 1000, "never");

    [Fact]
    public void Areas_ProductionList_IsSessionsThenSocketsThenRelayThenAssetsThenServeThenHttpInThatOrder()
    {
        Assert.Equal(["Sessions", "Sockets", "Relay", "Assets", "Serve", "Http", "Credentials", "Jobs", "Services", "Refresh", "Dispatch", "Overwatch", "Settings"], RootReducer.Areas.Select(area => area.Name).ToList());
    }

    [Fact]
    public void Reduce_TwoAreasHandleOneMessage_JoinsTheirEffectsInListOrder()
    {
        var first = Area("first", message => message is Ping, 10, "a1", "a2");
        var second = Area("second", message => message is Ping, 5, "b");
        var start = TestStates.Start(4100);

        var forward = RootReducer.Reduce([first, Skipped(), second], start, new Ping(), TestStates.Facts());
        var backward = RootReducer.Reduce([second, Skipped(), first], start, new Ping(), TestStates.Facts());

        Assert.Equal(["a1", "a2", "b"], forward.Effects.Cast<Tag>().Select(tag => tag.Text).ToList());
        Assert.Equal(["b", "a1", "a2"], backward.Effects.Cast<Tag>().Select(tag => tag.Text).ToList());
    }

    [Fact]
    public void Reduce_TwoAreasHandleOneMessage_ThreadsTheStateFromEachAreaIntoTheNext()
    {
        var first = Area("first", message => message is Ping, 10, "a");
        var second = Area("second", message => message is Ping, 5, "b");

        var result = RootReducer.Reduce([first, second], TestStates.Start(4100), new Ping(), TestStates.Facts());

        Assert.Equal([4100, 4110], result.Effects.Cast<Tag>().Select(tag => tag.Port).ToList());
        Assert.Equal(4115, result.State.Identity.Port);
    }

    [Fact]
    public void Reduce_AreaHandlesButEmitsNothing_ReturnsNoEffectsWithoutThrowing()
    {
        var quiet = Area("quiet", message => message is Ping, 1);

        var result = RootReducer.Reduce([quiet], TestStates.Start(4100), new Ping(), TestStates.Facts());

        Assert.Empty(result.Effects);
        Assert.Equal(4101, result.State.Identity.Port);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Reduce_NoAreaHandlesTheMessage_ThrowsNamedUnhandledMessageError(bool withASkippedArea)
    {
        IReadOnlyList<AreaReducer> areas = withASkippedArea ? [Skipped()] : [];

        var failure = Assert.Throws<InvalidOperationException>(() =>
            RootReducer.Reduce(areas, TestStates.Start(), new Ping(), TestStates.Facts())
        );

        Assert.Contains("unhandled message", failure.Message, StringComparison.Ordinal);
        Assert.Contains(nameof(Ping), failure.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void ReducerSources_ReadNoClockRandomEnvironmentFileOrSocket()
    {
        var offenders = ScanReducers(File.ReadAllText).ToList();

        var names = ReducerFiles().Select(Path.GetFileName).ToList();
        string[] mustScan = ["ServeReducer.cs", "HttpReducer.cs", "HttpBodies.cs", "HttpRoutes.cs", "HostGuard.cs", "ShutdownStages.cs", "HttpAnswers.cs"];
        Assert.All(mustScan, name => Assert.Contains(name, names));
        Assert.Empty(offenders);
    }

    [Theory]
    [InlineData("var t = TimeProvider.System.GetUtcNow();")]
    [InlineData("var x = Random.Shared.Next();")]
    [InlineData("var e = Environment.GetEnvironmentVariable(\"A\");")]
    [InlineData("File.ReadAllText(path);")]
    public void ReducerScan_SyntheticOffendingSource_IsFlagged(string snippet)
    {
        var offenders = ScanReducers(_ => snippet).ToList();

        Assert.NotEmpty(offenders);
    }

    private static readonly string[] EffectSideFiles =
    [
        "HttpBridge.cs", "HttpInterpreter.cs", "BindRival.cs", "DaemonServe.cs", "DaemonStartFailure.cs", "RunMark.cs", "IShutdownSignals.cs",
        "PortCandidates.cs", "ServeControl.cs", "ServeInterpreter.cs", "ServeOptions.cs", "WslGuard.cs", "HeapProbe.cs",
    ];

    private static string[] ReducerFiles()
    {
        var root = RepoPaths.Combine("native", "src", "Dg.Daemon");
        string[] folders = ["State", "Http", "Serve"];
        return folders
            .SelectMany(folder => Directory.EnumerateFiles(Path.Combine(root, folder), "*.cs", SearchOption.AllDirectories))
            .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}"))
            .Where(path => !EffectSideFiles.Contains(Path.GetFileName(path)))
            .ToArray();
    }

    private static IEnumerable<string> ScanReducers(Func<string, string> read)
    {
        foreach (var path in ReducerFiles())
        {
            var source = Comments().Replace(read(path), "");
            foreach (var banned in ReducerBans)
            {
                if (banned.IsMatch(source))
                    yield return $"{Path.GetFileName(path)}: {banned}";
            }
        }
    }

    [GeneratedRegex(@"//[^\n]*|/\*.*?\*/", RegexOptions.Singleline)]
    private static partial Regex Comments();
}

using Dg.Core.Redact;
using Dg.Daemon.Jobs;
using Dg.Daemon.Services;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Runtime;

public sealed class MessageFactsTableTests : IDisposable
{
    private static readonly DateTimeOffset Now = new(2026, 5, 6, 7, 8, 9, TimeSpan.Zero);
    private readonly RuntimeProbe _probe = new();

    public void Dispose() => _probe.Dispose();

    private static IDaemonMessage Request() => TestStates.Get(1, "/status", TestStates.Loopback(4100));

    public static TheoryData<IDaemonMessage> EveryKindOfMessage =>
        new()
        {
            TestStates.Get(1, "/status", TestStates.Loopback(4100)),
            new HttpClientAborted(1),
            new TimerFired("rival"),
            new Started(),
            new ShutdownRequested("SIGTERM"),
        };

    [Theory]
    [MemberData(nameof(EveryKindOfMessage))]
    public void For_AnyMessage_CarriesTheClockOfTheCall(IDaemonMessage message)
    {
        var facts = MessageFactsTable.For(message, Now, _probe.Logger);

        Assert.Equal(Now, facts.Now);
    }

    [Fact]
    public void For_HttpRequestAfterALoggedError_CarriesTheRedactedLastError()
    {
        const string raw = "Authorization: Bearer sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 failed";
        _probe.Logger.Error(raw);

        var facts = MessageFactsTable.For(Request(), Now, _probe.Logger);

        Assert.Equal(Redaction.Text(raw), facts.LastError);
        Assert.NotEqual(raw, facts.LastError);
    }

    [Fact]
    public void For_HttpRequestWithNoLoggedError_HasNoLastError()
    {
        var facts = MessageFactsTable.For(Request(), Now, _probe.Logger);

        Assert.Null(facts.LastError);
    }

    [Theory]
    [MemberData(nameof(EveryKindOfMessage))]
    public void For_OnlyTheMessagesFlaggedForTheLastError_CarryIt(IDaemonMessage message)
    {
        _probe.Logger.Error("something broke");

        var facts = MessageFactsTable.For(message, Now, _probe.Logger);

        Assert.Equal(message is HttpRequestReceived, facts.LastError is not null);
    }
}

public sealed class JobsConfigFactsTests : IDisposable
{
    private static readonly DateTimeOffset Now = new(2026, 5, 6, 7, 8, 9, TimeSpan.Zero);
    private readonly StoreHome _home = new();
    private readonly RuntimeProbe _probe = new();

    public void Dispose()
    {
        _home.Dispose();
        _probe.Dispose();
    }

    private MessageFacts For(IDaemonMessage message, string? config)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(_home.Paths.DaemonConfigPath)!);
        if (config is null)
            File.Delete(_home.Paths.DaemonConfigPath);
        else
            File.WriteAllText(_home.Paths.DaemonConfigPath, config);
        return MessageFactsTable.For(message, Now, _probe.Logger, new FactSources(_home.Paths));
    }

    public static TheoryData<IDaemonMessage> MessagesThatReadTheJobsTable =>
        new()
        {
            new Started(),
            new SessionsChanged("s-1"),
            new ActivityNoted(),
            new TimerFired(SessionsReducer.IdleKey),
            new JobTick(),
            new JobRunRequested("svc", "id-1"),
            new JobSummariesRead(new ReadJobSummaries(), []),
            new ServiceStartRequested("svc"),
            new ServiceStopRequested("svc"),
            new ServicesAutostartRequested(),
        };

    [Theory]
    [MemberData(nameof(MessagesThatReadTheJobsTable))]
    public void For_MessageThatReadsTheJobsTable_CarriesTheConfigAndReadsItTolerantly(IDaemonMessage message)
    {
        var facts = For(message, "{not json");

        Assert.NotNull(facts.JobsConfig);
        Assert.False(facts.JobsConfigUnreadable);
    }

    [Fact]
    public void For_MessageThatNeedsNoJobsTable_CarriesNone()
    {
        var facts = For(new HttpClientAborted(1), "{}");

        Assert.Null(facts.JobsConfig);
    }

    [Theory]
    [InlineData("{not json")]
    [InlineData("[1]")]
    public void For_JobCredentialsRequestOverABrokenConfig_FlagsTheTableUnreadable(string config)
    {
        var facts = For(TestStates.Get(1, "/jobs/svc/credentials", TestStates.Loopback(4100)), config);

        Assert.True(facts.JobsConfigUnreadable);
    }

    [Theory]
    [InlineData("{not json")]
    [InlineData("[1]")]
    public void For_ServiceRefreshOverABrokenConfig_FlagsTheTableUnreadable(string config)
    {
        var facts = For(new ServiceRefreshRequested(1, "a", "a/x", "svc"), config);

        Assert.True(facts.JobsConfigUnreadable);
    }

    [Fact]
    public void For_ServiceRefreshOverAMissingConfig_ReadsAnEmptyTableAndFlagsNothing()
    {
        var facts = For(new ServiceRefreshRequested(1, "a", "a/x", "svc"), null);

        Assert.False(facts.JobsConfigUnreadable);
        Assert.NotNull(facts.JobsConfig);
    }

    [Fact]
    public void For_JobsListOverABrokenConfig_StaysTolerantAndFlagsNothing()
    {
        var facts = For(TestStates.Get(1, "/jobs", TestStates.Loopback(4100)), "{not json");

        Assert.False(facts.JobsConfigUnreadable);
    }
}

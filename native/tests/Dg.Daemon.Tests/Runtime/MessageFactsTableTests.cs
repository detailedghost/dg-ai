using Dg.Core.Redact;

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

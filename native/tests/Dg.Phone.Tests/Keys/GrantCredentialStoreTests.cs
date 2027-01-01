using System.Text.Json;
using Dg.Core.Daemon;
using Dg.Core.Paths;
using Dg.Phone.Keys;
using Dg.Phone.Tests.Listener;

namespace Dg.Phone.Tests.Keys;

public sealed class GrantCredentialStoreTests : IAsyncLifetime
{
    private const string Token = "grant-token-0123456789";

    private static readonly GrantStoreOptions Fast = new(
        TimeSpan.FromMilliseconds(10000),
        TimeSpan.FromMilliseconds(10000),
        TimeSpan.FromMilliseconds(10000)
    );

    private readonly string _root = Directory.CreateTempSubdirectory("dg-phone-grant-").FullName;
    private readonly FakeDaemon _daemon = new();
    private DgPaths _paths = null!;

    public ValueTask InitializeAsync()
    {
        _paths = PidTestPaths.In(_root);
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        await _daemon.DisposeAsync();
        Directory.Delete(_root, recursive: true);
    }

    private void WriteGrant(string token = Token)
    {
        Directory.CreateDirectory(_paths.GrantsDir);
        File.WriteAllText(Path.Combine(_paths.GrantsDir, "phone-friend.token"), $"{token}\n");
    }

    private void WritePid(int? port = null, string? raw = null, int? pid = null)
    {
        Directory.CreateDirectory(_paths.DaemonDir);
        File.WriteAllText(
            _paths.PidPath,
            raw
                ?? $$$"""{"pid":{{{pid ?? Environment.ProcessId}}},"port":{{{port ?? _daemon.Port}}},"instanceId":"instance-1","versions":{"package":"9.7.0","protocol":1}}"""
        );
    }

    private GrantCredentialStore Store() => new(_paths, Fast);

    private static string Ok(JsonElement frame, string valueJson) =>
        $$$"""{"type":"cli-credentials-result","sessionId":"","requestId":"{{{Id(frame)}}}","ok":true,"value":{{{valueJson}}}}""";

    private static string Denied(JsonElement frame, string? errorJson = null) =>
        $$$"""{"type":"cli-credentials-result","sessionId":"","requestId":"{{{Id(frame)}}}","ok":false{{{(errorJson is null ? "" : ",\"error\":" + errorJson)}}}}""";

    private static string Id(JsonElement frame) => frame.GetProperty("requestId").GetString()!;

    private async Task<string?> Get(string name = "phone-friend/default/nostr-key") =>
        await Store().GetAsync(name, TestContext.Current.CancellationToken);

    private async Task<string> Failure(string name = "phone-friend/default/nostr-key") =>
        (
            await Assert.ThrowsAsync<GrantStoreException>(async () =>
                await Store().GetAsync(name, TestContext.Current.CancellationToken)
            )
        ).Message;

    [Fact]
    public async Task GetAsync_DaemonProcessHasExited_SendsNoGrantToken()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the dead process is a POSIX shell");
        WriteGrant();
        using var child = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("/bin/sh", ["-c", "exit 0"]))!;
        child.WaitForExit();
        WritePid(pid: child.Id);

        Assert.Equal("dg daemon is not running; start it with dg agent start", await Failure());
        Assert.Empty(_daemon.Headers);
    }

    [Fact]
    public async Task GetAsync_DaemonIsTheFirstProcessOfAContainer_ReadsTheKey()
    {
        WriteGrant();
        WritePid(pid: 1);
        _daemon.Replies = frame =>
            [Ok(frame, """{"value":"nsec1abc","meta":{},"updatedAt":"now"}""")];

        Assert.Equal(
            "nsec1abc",
            await new GrantCredentialStore(_paths, Fast with { Control = new FixedControl(SignalResult.Delivered) })
                .GetAsync("phone-friend/default/nostr-key", TestContext.Current.CancellationToken)
        );
    }

    [Theory]
    [InlineData(1, "impostor", SignalResult.Delivered)]
    [InlineData(1, "instance-1", SignalResult.NotPermitted)]
    [InlineData(1, "instance-1", SignalResult.NoSuchProcess)]
    [InlineData(0, "instance-1", SignalResult.Delivered)]
    [InlineData(-1, "instance-1", SignalResult.Delivered)]
    public async Task GetAsync_LowPidWithNoProofThatItIsDg_SendsNoGrantToken(int pid, string answer, SignalResult probe)
    {
        WriteGrant();
        WritePid(pid: pid);
        _daemon.InstanceId = answer;

        var failure = await Assert.ThrowsAsync<GrantStoreException>(async () =>
            await new GrantCredentialStore(_paths, Fast with { Control = new FixedControl(probe) })
                .GetAsync("phone-friend/default/nostr-key", TestContext.Current.CancellationToken)
        );

        Assert.Equal("dg daemon is not running; start it with dg agent start", failure.Message);
        Assert.Empty(_daemon.Headers);
    }

    private sealed class FixedControl(SignalResult probe) : IProcessControl
    {
        public SignalResult Send(int pid, ProcessSignal signal) =>
            signal == ProcessSignal.Probe ? probe : throw new InvalidOperationException("only a probe is allowed");

        public void Taskkill(int pid, bool tree) => throw new InvalidOperationException("only a probe is allowed");
    }

    [Fact]
    public async Task GetAsync_HealthAnswersAnotherInstanceId_SendsNoGrantToken()
    {
        WriteGrant();
        WritePid(pid: Environment.ProcessId);
        _daemon.InstanceId = "impostor";

        Assert.Equal("dg daemon is not running; start it with dg agent start", await Failure());
        Assert.Empty(_daemon.Headers);
    }

    [Fact]
    public async Task GetAsync_Grant_SendsTheGetFrameWithTheGrantAndReturnsTheValue()
    {
        WriteGrant();
        WritePid();
        _daemon.Replies = frame =>
            [Ok(frame, """{"value":"nsec1abc","meta":{},"updatedAt":"now"}""")];

        var value = await Get("Phone-Friend/Default/Nostr-Key");

        Assert.Equal("nsec1abc", value);
        Assert.Equal("phone-friend", _daemon.Headers["X-Dg-Grant-Prefix"]);
        Assert.Equal(Token, _daemon.Headers["X-Dg-Grant-Token"]);
        Assert.DoesNotContain("X-Dg-Session-Token", _daemon.Headers.Keys);
        using var frame = JsonDocument.Parse(_daemon.Frame!);
        var root = frame.RootElement;
        Assert.Equal(
            ["type", "requestId", "operation", "name", "grant"],
            root.EnumerateObject().Select(p => p.Name)
        );
        Assert.Equal("cli-credentials-request", root.GetProperty("type").GetString());
        Assert.Equal("get", root.GetProperty("operation").GetString());
        Assert.Equal("phone-friend/default/nostr-key", root.GetProperty("name").GetString());
        Assert.True(Guid.TryParse(root.GetProperty("requestId").GetString(), out _));
        Assert.Equal("phone-friend", root.GetProperty("grant").GetProperty("prefix").GetString());
        Assert.Equal(Token, root.GetProperty("grant").GetProperty("token").GetString());
    }

    [Fact]
    public async Task GetAsync_UnknownCredential_IsNull()
    {
        WriteGrant();
        WritePid();
        _daemon.Replies = frame => [Ok(frame, "null")];

        Assert.Null(await Get());
    }

    [Fact]
    public async Task GetAsync_RepliesForOtherRequestsAndGarbage_AreIgnoredUntilTheMatchingOne()
    {
        WriteGrant();
        WritePid();
        _daemon.Replies = frame =>
            [
                "not json",
                """{"type":"cli-credentials-result","requestId":"someone-else","ok":true,"value":{"value":"wrong"}}""",
                """{"type":"cli-recv-result","outcome":"empty"}""",
                Ok(frame, """{"value":"right","meta":{},"updatedAt":"now"}"""),
            ];

        Assert.Equal("right", await Get());
    }

    [Fact]
    public async Task GetAsync_DaemonSaysNotOk_ThrowsItsErrorOrTheDefault()
    {
        WriteGrant();
        WritePid();
        _daemon.Replies = frame => [Denied(frame, "\"no grant for that name\"")];
        Assert.Equal("no grant for that name", await Failure());

        _daemon.Replies = frame => [Denied(frame, "\"\"")];
        Assert.Equal("Credential request failed.", await Failure());

        _daemon.Replies = frame => [Denied(frame)];
        Assert.Equal("Credential request failed.", await Failure());
    }

    [Fact]
    public async Task GetAsync_ErrorFrame_SaysTheDaemonCannotServeCredentials()
    {
        WriteGrant();
        WritePid();
        _daemon.Replies = _ => ["""{"type":"error","sessionId":""}"""];

        Assert.Equal(
            "This dg daemon cannot serve credentials. Run dg install, then restart the daemon.",
            await Failure()
        );
    }

    [Fact]
    public async Task GetAsync_NoGrantToken_FailsBeforeLookingForTheDaemon()
    {
        Assert.Equal(
            "no credential grant for phone-friend; run dg credentials grant phone-friend",
            await Failure()
        );
    }

    [Theory]
    [InlineData(0)]
    [InlineData(129)]
    public async Task GetAsync_EmptyOrOversizedToken_IsRejectedBeforeConnecting(int length)
    {
        var token = new string('t', length);
        WriteGrant(token);
        WritePid();

        Assert.Equal(
            "credentials CLI request.grant.token must be a string of at most 128 bytes",
            await Failure()
        );
        Assert.Null(_daemon.Frame);
    }

    [Fact]
    public async Task GetAsync_InvalidNameAndOversizedToken_ReportsTheTokenFirst()
    {
        WriteGrant(new string('t', 129));
        WritePid();

        Assert.Equal(
            "credentials CLI request.grant.token must be a string of at most 128 bytes",
            await Failure("has space")
        );
        Assert.Null(_daemon.Frame);
    }

    [Theory]
    [InlineData("")]
    [InlineData("-leading-dash")]
    [InlineData("has space")]
    public async Task GetAsync_InvalidCredentialName_IsRejectedWithTheNameRule(string name)
    {
        WriteGrant();
        WritePid();

        Assert.StartsWith("credential name must be 1 to 128 letters", await Failure(name));
        Assert.Null(_daemon.Frame);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("{not json")]
    [InlineData(
        """{"pid":1,"port":1,"instanceId":"x","versions":{"package":"1","protocol":1},"token":"t"}"""
    )]
    [InlineData(
        """{"pid":1,"port":"7","instanceId":"x","versions":{"package":"1","protocol":1}}"""
    )]
    [InlineData("""{"pid":1,"port":7,"instanceId":"","versions":{"package":"1","protocol":1}}""")]
    [InlineData("""{"pid":1,"port":7,"instanceId":"x"}""")]
    public async Task GetAsync_MissingOrInvalidDaemonPidFile_SaysTheDaemonIsNotRunning(string? raw)
    {
        WriteGrant();
        if (raw is not null)
            WritePid(raw: raw);

        Assert.Equal("dg daemon is not running; start it with dg agent start", await Failure());
    }

    [Theory]
    [InlineData("0")]
    [InlineData("-1")]
    [InlineData("65536")]
    [InlineData("70000")]
    [InlineData("1e9")]
    [InlineData("8080.5")]
    public async Task GetAsync_DaemonPortThatIsNotAValidPort_SaysTheDaemonIsNotRunning(string port)
    {
        WriteGrant();
        WritePid(
            raw: $$$"""{"pid":{{{Environment.ProcessId}}},"port":{{{port}}},"instanceId":"instance-1","versions":{"package":"9.7.0","protocol":1}}"""
        );

        Assert.Equal("dg daemon is not running; start it with dg agent start", await Failure());
    }

    [Fact]
    public async Task GetAsync_FractionalDaemonPort_IsNotTruncatedToALiveDaemon()
    {
        WriteGrant();
        WritePid(
            raw: $$$"""{"pid":{{{Environment.ProcessId}}},"port":{{{_daemon.Port}}}.5,"instanceId":"instance-1","versions":{"package":"9.7.0","protocol":1}}"""
        );
        _daemon.Replies = frame =>
            [Ok(frame, """{"value":"nsec1abc","meta":{},"updatedAt":"now"}""")];

        Assert.Equal("dg daemon is not running; start it with dg agent start", await Failure());
        Assert.Null(_daemon.Frame);
    }

    [Fact]
    public async Task GetAsync_NothingListeningOnThePort_SaysTheDaemonIsNotRunning()
    {
        WriteGrant();
        var dead = new FakeDaemon();
        var port = dead.Port;
        await dead.DisposeAsync();
        WritePid(port);

        Assert.Equal("dg daemon is not running; start it with dg agent start", await Failure());
    }

    [Fact]
    public async Task GetAsync_LiveDaemonThatRefusesTheGrant_SaysToRotateIt()
    {
        WriteGrant();
        WritePid();
        _daemon.RejectUpgrade = true;

        Assert.Equal(
            "dg daemon refused the credential grant for phone-friend; run dg credentials grant phone-friend to rotate it",
            await Failure()
        );
    }

    [Theory]
    [InlineData(false, "instance-1")]
    [InlineData(true, "another-instance")]
    public async Task GetAsync_RefusalFromADaemonThatIsNotTheRecordedOne_SaysTheDaemonIsNotRunning(
        bool healthy,
        string instance
    )
    {
        WriteGrant();
        WritePid();
        _daemon.RejectUpgrade = true;
        _daemon.Healthy = healthy;
        _daemon.InstanceId = instance;

        Assert.Equal("dg daemon is not running; start it with dg agent start", await Failure());
    }

    [Fact]
    public async Task GetAsync_DaemonThatNeverAnswers_TimesOut()
    {
        WriteGrant();
        WritePid();
        _daemon.NeverReply = true;

        Assert.Equal("dg daemon did not answer the CLI request", await Failure());
    }

    [Fact]
    public async Task GetAsync_ReplyOverTheCap_FailsInsteadOfBufferingIt()
    {
        WriteGrant();
        WritePid();
        _daemon.Replies = _ => [new string('x', CredentialWire.MaxReplyBytes + 1)];

        Assert.Equal("the dg daemon CLI connection failed", await Failure());
    }

    [Fact]
    public async Task GetAsync_LargeReplyUnderTheCap_ArrivesWhole()
    {
        WriteGrant();
        WritePid();
        var padding = new string('p', 100_000);
        _daemon.Replies = frame =>
            [
                Ok(
                    frame,
                    $$"""{"value":"nsec1abc","meta":{"pad":"{{padding}}"},"updatedAt":"now"}"""
                ),
            ];

        Assert.Equal("nsec1abc", await Get());
    }

    [Fact]
    public async Task GetAsync_DaemonThatClosesTheConnection_SaysSo()
    {
        WriteGrant();
        WritePid();
        _daemon.CloseWithoutReply = true;

        Assert.Equal("dg daemon closed the CLI connection", await Failure());
    }

    [Fact]
    public async Task GetAsync_CallerCancels_SurfacesTheCancellationNotATimeout()
    {
        WriteGrant();
        WritePid();
        _daemon.NeverReply = true;
        using var cancel = new CancellationTokenSource(TimeSpan.FromMilliseconds(150));

        await Assert.ThrowsAnyAsync<OperationCanceledException>(async () =>
            await new GrantCredentialStore(_paths, GrantStoreOptions.Default).GetAsync(
                "phone-friend/default/nostr-key",
                cancel.Token
            )
        );
    }

    [Fact]
    public async Task GetAsync_Failures_NeverCarryTheGrantToken()
    {
        WriteGrant();
        WritePid();
        _daemon.Replies = frame => [Denied(frame, "\"denied\"")];
        var messages = new List<string> { await Failure() };
        _daemon.RejectUpgrade = true;
        messages.Add(await Failure());
        _daemon.RejectUpgrade = false;
        _daemon.CloseWithoutReply = true;
        messages.Add(await Failure());

        Assert.All(messages, message => Assert.DoesNotContain(Token, message));
    }
}

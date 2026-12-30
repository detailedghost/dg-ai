using Dg.Core.Daemon;
using Dg.Core.Paths;
using Dg.Phone.Keys;
using Dg.Phone.Tests.Listener;

namespace Dg.Phone.Tests.Keys;

public sealed class CliSessionResolverTests : IAsyncLifetime
{
    private static readonly GrantStoreOptions Fast = new(
        TimeSpan.FromSeconds(10),
        TimeSpan.FromSeconds(10),
        TimeSpan.FromSeconds(10)
    )
    {
        Lookup = TimeSpan.FromSeconds(10),
    };

    private readonly string _root = RealPath.Resolve(Directory.CreateTempSubdirectory("dg-phone-session-").FullName)!;
    private readonly FakeDaemon _daemon = new();
    private TimeSpan _lookup = Fast.Lookup;
    private DgPaths _paths = null!;
    private string _work = null!;

    public ValueTask InitializeAsync()
    {
        _paths = PidTestPaths.In(_root);
        _work = Path.Combine(_root, "work");
        Directory.CreateDirectory(_work);
        WritePid();
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        await _daemon.DisposeAsync();
        Directory.Delete(_root, recursive: true);
    }

    private void WritePid(double protocol = 1, int? pid = null)
    {
        Directory.CreateDirectory(_paths.DaemonDir);
        File.WriteAllText(
            _paths.PidPath,
            $$$"""{"pid":{{{pid ?? Environment.ProcessId}}},"port":{{{_daemon.Port}}},"instanceId":"instance-1","versions":{"package":"9.7.0","protocol":{{{protocol}}}}}"""
        );
    }

    private void WriteOwner(string token = "owner-token") =>
        File.WriteAllText(Path.Combine(_paths.DaemonDir, "owner.token"), $"{token}\n");

    private void WriteSessionFile(string id, string cwd, string token = "file-token", string? friendly = null)
    {
        Directory.CreateDirectory(_paths.SessionsDir);
        var name = friendly is null ? "" : $",\"friendlyName\":\"{friendly}\"";
        File.WriteAllText(
            Path.Combine(_paths.SessionsDir, $"{id}.json"),
            $$$"""{"sessionId":"{{{id}}}","token":"{{{token}}}","cwd":{{{Quote(cwd)}}},"agentIdentity":"agent"{{{name}}}}"""
        );
    }

    private static string Quote(string text) =>
        $"\"{text.Replace("\\", "\\\\", StringComparison.Ordinal).Replace("\"", "\\\"", StringComparison.Ordinal)}\"";

    private static string Local(params (string Id, string Cwd, string? Token, string? Friendly)[] sessions) =>
        "{\"sessions\":["
        + string.Join(
            ",",
            sessions.Select(s =>
                $$"""{"sessionId":"{{s.Id}}","cwd":{{Quote(s.Cwd)}},"agentIdentity":"agent"{{(s.Token is null ? "" : $",\"token\":\"{s.Token}\"")}}{{(s.Friendly is null ? "" : $",\"friendlyName\":\"{s.Friendly}\"")}}}"""
            )
        )
        + "]}";

    private ValueTask<CliSession?> Resolve(string? sessionId = null, string? cwd = null)
    {
        Dictionary<string, string?> env = [];
        if (sessionId is not null)
            env["DG_SESSION_ID"] = sessionId;
        return new CliSessionResolver(_paths, env, cwd ?? _work, Fast with { Lookup = _lookup }).ResolveAsync(
            TestContext.Current.CancellationToken
        );
    }

    [Fact]
    public async Task ResolveAsync_OneLocalSessionInTheCwd_ReturnsItWithItsTokenAndSendsTheOwnerToken()
    {
        WriteOwner();
        _daemon.LocalSessions = _ => (200, Local(("s1", _work, "tok-1", null), ("s2", _root, "tok-2", null)));

        var session = await Resolve();

        Assert.Equal(new CliSession(_daemon.Port, "s1", "tok-1"), session);
        Assert.Equal(("", "owner-token"), _daemon.LocalRequests.Single());
    }

    [Fact]
    public async Task ResolveAsync_LocalSessionsRedirect_DoesNotTakeTheOwnerTokenToTheOtherPort()
    {
        WriteOwner();
        await using var other = new FakeDaemon { LocalSessions = _ => (200, Local(("s1", _work, "tok-1", null))) };
        _daemon.LocalRedirect = $"http://127.0.0.1:{other.Port}/sessions/local";

        Assert.Null(await Resolve());
        Assert.Empty(other.LocalRequests);
    }

    [Fact]
    public async Task ResolveAsync_DaemonProcessHasExited_SendsNoTokenToTheOldPort()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the dead process is a POSIX shell");
        WriteOwner();
        WriteSessionFile("s1", _work);
        _daemon.LocalSessions = _ => (200, Local(("s1", _work, "tok-1", null)));
        WritePid(pid: ExitedPid());

        Assert.Null(await Resolve());
        Assert.Empty(_daemon.LocalRequests);
    }

    [Fact]
    public async Task ResolveAsync_DaemonPidBelongsToAnotherUser_SendsNoToken()
    {
        Assert.SkipUnless(
            OperatingSystem.IsLinux() && SystemProcessControl.Instance.Send(2, ProcessSignal.Probe) == SignalResult.NotPermitted,
            "needs a process of another user at pid 2"
        );
        WriteOwner();
        WriteSessionFile("s1", _work);
        WritePid(pid: 2);

        Assert.Null(await Resolve());
        Assert.Empty(_daemon.LocalRequests);
    }

    [Fact]
    public async Task ResolveAsync_HealthAnswersAnotherInstanceId_SendsNoToken()
    {
        WriteOwner();
        WriteSessionFile("s1", _work);
        WritePid(pid: Environment.ProcessId);
        _daemon.InstanceId = "impostor";

        Assert.Null(await Resolve());
        Assert.Empty(_daemon.LocalRequests);
    }

    [Fact]
    public async Task ResolveAsync_HealthRedirectsToAnotherDaemon_SendsNoToken()
    {
        WriteOwner();
        WriteSessionFile("s1", _work);
        await using var elsewhere = new FakeDaemon();
        _daemon.HealthRedirect = $"http://127.0.0.1:{elsewhere.Port}/healthz";

        Assert.Null(await Resolve());
        Assert.Empty(_daemon.LocalRequests);
    }

    private static int ExitedPid()
    {
        using var child = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("/bin/sh", ["-c", "exit 0"]))!;
        child.WaitForExit();
        return child.Id;
    }

    [Fact]
    public async Task ResolveAsync_NoOwnerToken_ReadsSessionFilesAndAsksTheDaemonNothing()
    {
        WriteSessionFile("s1", _work);

        var session = await Resolve();

        Assert.Equal(new CliSession(_daemon.Port, "s1", "file-token"), session);
        Assert.Empty(_daemon.LocalRequests);
    }

    [Theory]
    [InlineData(404, "")]
    [InlineData(200, "not json")]
    [InlineData(200, "{\"sessions\":\"nope\"}")]
    [InlineData(200, "{\"sessions\":[]}")]
    public async Task ResolveAsync_LocalListUnusable_FallsBackToSessionFiles(int status, string body)
    {
        WriteOwner();
        WriteSessionFile("s1", _work);
        _daemon.LocalSessions = _ => (status, body);

        Assert.Equal("s1", (await Resolve())?.SessionId);
    }

    [Fact]
    public async Task ResolveAsync_LocalListHangs_FallsBackToSessionFilesAfterTheLookupLimit()
    {
        WriteOwner();
        WriteSessionFile("s1", _work);
        _daemon.LocalHangs = true;
        _lookup = TimeSpan.FromMilliseconds(300);

        Assert.Equal("s1", (await Resolve())?.SessionId);
    }

    [Fact]
    public async Task ResolveAsync_LocalRecordHasNoToken_AsksForThatSessionAlone()
    {
        WriteOwner();
        _daemon.LocalSessions = query =>
            query.Length == 0
                ? (200, Local(("s1", _work, null, null)))
                : (200, Local(("s1", _work, "detailed", null)));

        var session = await Resolve();

        Assert.Equal("detailed", session?.Token);
        Assert.Equal(["", "?session=s1"], _daemon.LocalRequests.Select(static r => r.Query));
    }

    [Fact]
    public async Task ResolveAsync_RecordStaysWithoutAToken_IsNull()
    {
        WriteOwner();
        _daemon.LocalSessions = _ => (200, Local(("s1", _work, null, null)));

        Assert.Null(await Resolve());
    }

    [Fact]
    public async Task ResolveAsync_SessionIdInTheEnvironment_WinsOverTheCwd()
    {
        WriteSessionFile("s1", _work);
        WriteSessionFile("s2", _root, "other-token");

        var session = await Resolve("s2");

        Assert.Equal(new CliSession(_daemon.Port, "s2", "other-token"), session);
    }

    [Fact]
    public async Task ResolveAsync_FriendlyNameInTheEnvironment_MatchesAfterIds()
    {
        WriteSessionFile("s1", _work, friendly: "builder");
        WriteSessionFile("builder", _root, "id-token");
        WriteSessionFile("s3", _root, "name-token", friendly: "reviewer");

        Assert.Equal("id-token", (await Resolve("builder"))?.Token);
        Assert.Equal("name-token", (await Resolve("reviewer"))?.Token);
    }

    [Fact]
    public async Task ResolveAsync_EnvironmentNamesNoSession_IsNull()
    {
        WriteSessionFile("s1", _work);

        Assert.Null(await Resolve("ghost"));
    }

    [Fact]
    public async Task ResolveAsync_EmptySessionIdInTheEnvironment_CountsAsUnset()
    {
        WriteSessionFile("s1", _work);

        Assert.Equal("s1", (await Resolve("", null))?.SessionId);
    }

    [Fact]
    public async Task ResolveAsync_TwoSessionsInTheCwd_IsNull()
    {
        WriteSessionFile("s1", _work);
        WriteSessionFile("s2", _work);

        Assert.Null(await Resolve());
    }

    [Fact]
    public async Task ResolveAsync_NoSessionInTheCwd_IsNull()
    {
        WriteSessionFile("s1", _root);

        Assert.Null(await Resolve());
    }

    [Fact]
    public async Task ResolveAsync_RecordCwdReachesTheSameDirectoryThroughASymlinkedParent_Matches()
    {
        var link = Path.Combine(_root, "alias");
        Directory.CreateSymbolicLink(link, _root);
        WriteSessionFile("s1", Path.Combine(link, "work"));

        Assert.Equal("s1", (await Resolve())?.SessionId);
    }

    [Fact]
    public async Task ResolveAsync_RecordWithAnEmptyCwd_IsSkippedNotAFailure()
    {
        WriteSessionFile("s1", "");
        WriteSessionFile("s2", _work);

        Assert.Equal("s2", (await Resolve())?.SessionId);
    }

    [Fact]
    public async Task ResolveAsync_RecordCwdIsGone_DoesNotMatch()
    {
        WriteSessionFile("s1", Path.Combine(_root, "deleted"));

        Assert.Null(await Resolve());
    }

    [Fact]
    public async Task ResolveAsync_DaemonSpeaksAnotherProtocol_IsNull()
    {
        WriteSessionFile("s1", _work);
        WritePid(protocol: 2);

        Assert.Null(await Resolve());
    }

    [Fact]
    public async Task ResolveAsync_NoPidFile_IsNull()
    {
        WriteSessionFile("s1", _work);
        File.Delete(_paths.PidPath);

        Assert.Null(await Resolve());
    }

    [Fact]
    public async Task ResolveAsync_SessionFilesThatAreIncomplete_AreSkipped()
    {
        Directory.CreateDirectory(_paths.SessionsDir);
        File.WriteAllText(Path.Combine(_paths.SessionsDir, "a.json"), "not json");
        File.WriteAllText(
            Path.Combine(_paths.SessionsDir, "b.json"),
            $$$"""{"sessionId":"b","cwd":{{{Quote(_work)}}},"agentIdentity":"agent"}"""
        );
        File.WriteAllText(Path.Combine(_paths.SessionsDir, "c.txt"), "ignored");
        WriteSessionFile("d", _work);

        Assert.Equal("d", (await Resolve())?.SessionId);
    }
}

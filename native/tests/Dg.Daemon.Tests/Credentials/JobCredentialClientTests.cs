using Dg.Core.Credentials;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Commands.Job;
using Dg.Daemon.Credentials;
using Dg.Daemon.Errors;
using Dg.Daemon.Tests.Commands;
using Dg.Daemon.Tests.Commands.Job;

namespace Dg.Daemon.Tests.Credentials;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class JobCredentialClientTests : IDisposable
{
    private const string Owner = "owner-token-for-the-test";
    private readonly LifecycleRig _rig = new();
    private CaptureDaemon? _daemon;

    public void Dispose()
    {
        _daemon?.Dispose();
        _rig.Dispose();
    }

    private JobCredentialClient Client(Func<CapturedRequest, (int Status, string Body)>? reply = null, bool pidFile = true)
    {
        Assert.SkipUnless(!OperatingSystem.IsWindows(), "needs POSIX modes");
        _daemon = new CaptureDaemon(reply ?? (_ => CaptureDaemon.Ok("{}")));
        Directory.CreateDirectory(_rig.Paths.DaemonDir);
        File.WriteAllText(OwnerToken.PathFor(_rig.Paths), Owner);
        File.SetUnixFileMode(OwnerToken.PathFor(_rig.Paths), UnixFileMode.UserRead | UnixFileMode.UserWrite);
        if (pidFile)
            _rig.WritePidFile(LifecycleRig.HandleOn(_daemon.Port, Environment.ProcessId));
        return new JobCredentialClient(_rig.Paths, "bot", new LoopbackHttp());
    }

    [Fact]
    public async Task SetAsync_ValueAndMeta_PostsTheBunBodyWithTheOwnerTokenToTheJobCredentialsRoute()
    {
        var client = Client();

        await client.SetAsync("tool/token", new Secret("s3cr3t-value"), JsJson.Parse("""{"account":"me"}"""u8.ToArray()), TestContext.Current.CancellationToken);

        var request = Assert.Single(_daemon!.Requests);
        Assert.Equal("POST", request.Method);
        Assert.Equal("/jobs/bot/credentials", request.Path);
        Assert.Equal(Owner, request.Headers["X-Dg-Owner-Token"]);
        Assert.Equal("application/json", request.Headers["Content-Type"]);
        Assert.Equal("""{"operation":"set","name":"tool/token","value":"s3cr3t-value","meta":{"account":"me"}}""", request.Body);
    }

    [Fact]
    public async Task SetAsync_NoMeta_LeavesTheMetaKeyOut()
    {
        var client = Client();

        await client.SetAsync("tool/token", new Secret("v"), null, TestContext.Current.CancellationToken);

        Assert.Equal("""{"operation":"set","name":"tool/token","value":"v"}""", _daemon!.Requests.Single().Body);
    }

    [Fact]
    public async Task SetAsync_ValueWithQuotesAndNonAscii_IsEscapedLikeJsonStringify()
    {
        var client = Client();
        var value = "a\"b\\c\n" + char.ConvertFromUtf32(0xE9) + char.ConvertFromUtf32(0x2028);

        await client.SetAsync("n", new Secret(value), null, TestContext.Current.CancellationToken);

        var expected = "{\"operation\":\"set\",\"name\":\"n\",\"value\":\"a\\\"b\\\\c\\n" + char.ConvertFromUtf32(0xE9) + char.ConvertFromUtf32(0x2028) + "\"}";
        Assert.Equal(expected, _daemon!.Requests.Single().Body);
    }

    [Fact]
    public async Task StatusAsync_Answer_ReadsTheGrantStateAndTheStoredCredentials()
    {
        var client = Client(_ => CaptureDaemon.Ok("""{"prefix":"tool","grant":"ok","credentials":[{"name":"tool/token","meta":{},"updatedAt":"2026-01-02T03:04:05.000Z"}]}"""));

        var status = await client.StatusAsync(TestContext.Current.CancellationToken);

        Assert.Equal("""{"operation":"status"}""", _daemon!.Requests.Single().Body);
        Assert.Equal("tool", status.Prefix);
        Assert.Equal("ok", status.Grant);
        Assert.Equal("tool/token", Assert.Single(status.Credentials).Name);
    }

    [Fact]
    public async Task DeleteAsync_Answer_GivesTheDeletedFlag()
    {
        var client = Client(_ => CaptureDaemon.Ok("""{"deleted":true}"""));

        Assert.True(await client.DeleteAsync("tool/token", TestContext.Current.CancellationToken));
        Assert.Equal("""{"operation":"delete","name":"tool/token"}""", _daemon!.Requests.Single().Body);
    }

    [Fact]
    public async Task EnsureGrantAsyncAndRotateGrantAsync_PostTheBunOperations()
    {
        var client = Client(_ => CaptureDaemon.Ok("""{"created":true,"path":"/g/token"}"""));

        var ensured = await client.EnsureGrantAsync(TestContext.Current.CancellationToken);
        var rotated = await client.RotateGrantAsync(TestContext.Current.CancellationToken);

        Assert.Equal(["""{"operation":"ensure-grant"}""", """{"operation":"rotate-grant"}"""], _daemon!.Requests.Select(request => request.Body));
        Assert.True(ensured.Created);
        Assert.Equal("/g/token", ensured.Path);
        Assert.Equal("/g/token", rotated.Path);
    }

    [Fact]
    public async Task SetAsync_RefusalWithAnErrorText_ThrowsThatText()
    {
        var client = Client(_ => (400, """{"ok":false,"error":"credential is too large"}"""));

        var failure = await Assert.ThrowsAsync<DaemonCliException>(() => client.SetAsync("n", new Secret("v"), null, TestContext.Current.CancellationToken));

        Assert.Equal("credential is too large", failure.Message);
    }

    [Fact]
    public async Task StatusAsync_NotFoundWithNoErrorText_SaysTheDaemonIsOlder()
    {
        var client = Client(_ => (404, "{}"));

        var failure = await Assert.ThrowsAsync<DaemonCliException>(() => client.StatusAsync(TestContext.Current.CancellationToken));

        Assert.Equal("this dg daemon is older than the CLI — run dg daemon restart", failure.Message);
    }

    [Fact]
    public async Task StatusAsync_OtherStatusWithNoErrorText_NamesTheStatusAndTheJob()
    {
        var client = Client(_ => (500, "oops"));

        var failure = await Assert.ThrowsAsync<DaemonCliException>(() => client.StatusAsync(TestContext.Current.CancellationToken));

        Assert.Equal("dg daemon answered 500 for the credentials of job \"bot\"", failure.Message);
    }

    [Fact]
    public async Task StatusAsync_NoPidFile_SaysTheDaemonIsNotRunning()
    {
        var client = Client(pidFile: false);

        var failure = await Assert.ThrowsAsync<DaemonCliException>(() => client.StatusAsync(TestContext.Current.CancellationToken));

        Assert.Equal("dg daemon is not running; start it with dg daemon start", failure.Message);
    }

    [Fact]
    public void PendingCredential_ToString_PrintsNoValue()
    {
        var pending = new PendingCredential("token", "tool/token", new Secret("s3cr3t-value"), JsJson.Parse("{}"u8.ToArray()));

        Assert.DoesNotContain("s3cr3t-value", pending.ToString());
    }

    [Fact]
    public void JobCredentialClient_ToString_PrintsNoOwnerToken()
    {
        var client = Client();

        Assert.DoesNotContain(Owner, client.ToString());
    }
}

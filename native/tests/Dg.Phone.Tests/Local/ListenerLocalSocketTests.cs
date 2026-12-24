using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using Dg.Phone.Listener;
using Dg.Phone.Local;
using Dg.Phone.Receive;
using Dg.Phone.Store;
using Dg.Phone.Tests.Listener;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Local;

[UnsupportedOSPlatform("windows")]
public sealed class ListenerLocalSocketTests : IDisposable
{
    private readonly ListenerRig _rig = new();

    public void Dispose() => _rig.Dispose();

    private string SocketPath => LocalEndpoint.SocketPath(_rig.Paths.PhoneRoot);

    [DllImport("libc", EntryPoint = "mknod", SetLastError = true)]
    private static extern int MakeNode(string path, uint mode, ulong device);

    private async Task StartedAsync()
    {
        _rig.Start_();
        await _rig.WaitUntilAsync(() => _rig.Pool.Queried.Count >= 2);
    }

    [Fact]
    public async Task RunAsync_Starting_ServesAPrivateSocketAfterTheLockIsHeld()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        await StartedAsync();

        await _rig.WaitUntilAsync(() => File.Exists(SocketPath));

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(SocketPath));
        Assert.True(File.Exists(LockClaim.PathIn(_rig.Paths)));
        await using var client = await LocalClient.ConnectAsync(_rig.Paths.PhoneRoot, TestContext.Current.CancellationToken);
        Assert.NotNull(client);
    }

    [Fact]
    public async Task RunAsync_Stopped_RemovesTheSocketFile()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        await StartedAsync();
        await _rig.WaitUntilAsync(() => File.Exists(SocketPath));

        await _rig.StopAsync();

        Assert.False(File.Exists(SocketPath));
    }

    [Fact]
    public async Task RunAsync_AnotherListenerHoldsTheLock_BindsNothing()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        Directory.CreateDirectory(_rig.Paths.PhoneRoot);
        await File.WriteAllTextAsync(LockClaim.PathIn(_rig.Paths), Environment.ProcessId.ToString(), TestContext.Current.CancellationToken);
        _rig.Seams = new LockSeams(static _ => HolderVerdict.Ours, null, null);

        _rig.Start_();
        await _rig.Running!.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.False(File.Exists(SocketPath));
    }

    [Fact]
    public async Task RunAsync_SocketFileLeftByAKilledListener_IsReplacedOnTheNextStart()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        Directory.CreateDirectory(_rig.Paths.PhoneRoot);
        Assert.SkipUnless(OperatingSystem.IsLinux(), "mknod makes sockets only on Linux");
        Assert.Equal(0, MakeNode(SocketPath, 0xC180, 0));

        await StartedAsync();

        await _rig.WaitUntilAsync(() => LocalClient.ConnectAsync(_rig.Paths.PhoneRoot, CancellationToken.None).AsTask().GetAwaiter().GetResult() is not null);
        Assert.False(_rig.Logged(line => line.Contains("local socket is off")));
    }

    [Fact]
    public async Task RunAsync_SocketPathTooLong_LogsOneLineAndStillReceives()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix socket path limit");
        var parent = Directory.CreateTempSubdirectory("dgl").FullName;
        try
        {
            var longPaths = Listener.PidTestPaths.In(Path.Combine(parent, new string('d', 130)));
            Directory.CreateDirectory(longPaths.PhoneRoot);
            _rig.Seams = null;
            var options = _rig.Options() with { Paths = longPaths };
            using var stop = new CancellationTokenSource();
            var run = new ListenerRunner(options).RunAsync(stop.Token);
            await _rig.WaitUntilAsync(() => _rig.Pool.Queried.Count >= 2);

            _rig.Pool.Deliver(_rig.FromPeer("hello there", ListenerRig.Start - 5));
            await _rig.WaitUntilAsync(() => _rig.HookCommand.Calls == 1);

            Assert.Equal(1, _rig.CountLogs(line => line.Contains("local socket is off") && line.Contains("too long")));
            Assert.False(File.Exists(LocalEndpoint.SocketPath(longPaths.PhoneRoot)));
            await stop.CancelAsync();
            await run;
        }
        finally
        {
            Directory.Delete(parent, true);
        }
    }

    [Fact]
    public async Task RunAsync_RowStoredByTheListener_ReachesASubscriber()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        await StartedAsync();
        await _rig.WaitUntilAsync(() => File.Exists(SocketPath));
        await using var client = await LocalClient.ConnectAsync(_rig.Paths.PhoneRoot, TestContext.Current.CancellationToken);
        var rows = (await client!.SubscribeAsync(TestContext.Current.CancellationToken))!.GetAsyncEnumerator(TestContext.Current.CancellationToken);

        _rig.Pool.Deliver(_rig.FromPeer("hello there", ListenerRig.Start - 5));

        Assert.True(await rows.MoveNextAsync());
        Assert.NotNull(_rig.Db.GetMessage(rows.Current.Id));
    }

    [Fact]
    public async Task RunAsync_ConfirmSettingChangedWhileRunning_IsUsedForTheNextPublish()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var ct = TestContext.Current.CancellationToken;
        await StartedAsync();
        await _rig.WaitUntilAsync(() => File.Exists(SocketPath));
        await using var client = await LocalClient.ConnectAsync(_rig.Paths.PhoneRoot, ct);
        var to = TestKeys.New("to");
        _rig.Db.SetJson(PhoneStore.PublishConfirmSetting, "42000");

        var reply = await client!.PublishAsync(TestKeys.Wrap(to, "hi", ListenerRig.Start), NpubCodec.FromHex(to.Pub), ["wss://relay.example"], LocalProtocol.Full, null, ct);

        Assert.True(reply!.Ok);
        Assert.Contains(TimeSpan.FromSeconds(42), _rig.Pool.Confirms);
    }

    [Fact]
    public void IsNative_EnvOff_IsFalseSoNoListenerAndNoSocketStart()
    {
        Assert.False(PhoneGate.IsNative(new Dictionary<string, string?> { ["DG_PHONE_NATIVE"] = "0" }));
        Assert.False(File.Exists(SocketPath));
    }
}

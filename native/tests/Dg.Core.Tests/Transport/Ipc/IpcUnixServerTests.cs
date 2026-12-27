using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using Dg.Core.Transport.Ipc;

namespace Dg.Core.Tests.Transport.Ipc;

[UnsupportedOSPlatform("windows")]
public sealed class IpcUnixServerTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dgu").FullName;

    [DllImport("libc", EntryPoint = "umask")]
    private static extern uint SetUmask(uint mask);

    [DllImport("libc", EntryPoint = "mknod", SetLastError = true)]
    private static extern int MakeNode(string path, uint mode, ulong device);

    private static async Task<int> ReceiveOrReset(Socket client, CancellationToken ct)
    {
        try
        {
            return await client.ReceiveAsync(new byte[1], ct);
        }
        catch (SocketException ex) when (ex.SocketErrorCode == SocketError.ConnectionReset)
        {
            return 0;
        }
    }

    public void Dispose() => Directory.Delete(_root, true);

    private string SocketIn(string folder) => Path.Combine(_root, folder, "s.sock");

    [Fact]
    public async Task Bind_FreshPath_CreatesSocketWithMode0600InFolderWith0700()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix socket modes");
        var path = SocketIn("a");
        var previous = SetUmask(0);
        IpcBindResult result;
        try
        {
            result = IpcUnixServer.Bind(path);
        }
        finally
        {
            SetUmask(previous);
        }
        await using var server = result.Server;

        Assert.Equal(IpcBindStatus.Bound, result.Status);
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(path));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, File.GetUnixFileMode(Path.GetDirectoryName(path)!));
    }

    [Fact]
    public async Task Bind_ExistingWideFolder_TightensItTo0700()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix socket modes");
        var folder = Path.Combine(_root, "wide");
        Directory.CreateDirectory(folder);
        File.SetUnixFileMode(folder, (UnixFileMode)0b111_111_111);

        var result = IpcUnixServer.Bind(Path.Combine(folder, "s.sock"));
        await using var server = result.Server;

        Assert.True(result.IsBound);
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, File.GetUnixFileMode(folder));
    }

    [Fact]
    public async Task Bind_LiveSocket_IsRefusedAndTheFirstServerKeepsServing()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("live");
        await using var first = IpcUnixServer.Bind(path).Server;

        var second = IpcUnixServer.Bind(path);

        Assert.Equal(IpcBindStatus.InUse, second.Status);
        Assert.Null(second.Server);
        Assert.True(File.Exists(path));
        using var client = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        await client.ConnectAsync(new UnixDomainSocketEndPoint(path), TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task Bind_DeadSocketFile_IsReplaced()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("dead");
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        Assert.SkipUnless(OperatingSystem.IsLinux(), "mknod makes sockets only on Linux");
        Assert.Equal(0, MakeNode(path, 0xC180, 0));
        Assert.True(File.Exists(path));

        var result = IpcUnixServer.Bind(path);
        await using var server = result.Server;

        Assert.Equal(IpcBindStatus.Bound, result.Status);
        using var client = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        await client.ConnectAsync(new UnixDomainSocketEndPoint(path), TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task Bind_AnotherProcessRecoversTheDeadSocket_WaitsForItsLock()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "mknod makes sockets only on Linux");
        var path = SocketIn("held");
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        Assert.Equal(0, MakeNode(path, 0xC180, 0));
        Assert.True(UnixFileType.TryIdentity(path, out var dead));
        Task<IpcBindResult> binding;
        using (new FileStream(IpcUnixServer.LockPath(path), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
        {
            binding = Task.Run(() => IpcUnixServer.Bind(path), TestContext.Current.CancellationToken);
            await Task.Delay(300, TestContext.Current.CancellationToken);

            Assert.False(binding.IsCompleted);
            Assert.True(UnixFileType.TryIdentity(path, out var now));
            Assert.Equal(dead, now);
        }

        var result = await binding;
        await using var server = result.Server;

        Assert.Equal(IpcBindStatus.Bound, result.Status);
    }

    [Fact]
    public void Bind_LockHeldPastTheLimit_IsInUseAndKeepsTheSocketFile()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "mknod makes sockets only on Linux");
        var path = SocketIn("stuck");
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        Assert.Equal(0, MakeNode(path, 0xC180, 0));
        using var held = new FileStream(IpcUnixServer.LockPath(path), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);

        var result = IpcUnixServer.Bind(path);

        Assert.Equal(IpcBindStatus.InUse, result.Status);
        Assert.True(UnixFileType.IsSocket(path));
    }

    [Fact]
    public async Task Bind_ManyBindersOnOneDeadSocket_ExactlyOneWins()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "mknod makes sockets only on Linux");
        var path = SocketIn("many");
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        Assert.Equal(0, MakeNode(path, 0xC180, 0));

        var results = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => Task.Run(() => IpcUnixServer.Bind(path))));

        var winner = Assert.Single(results, r => r.IsBound);
        await using var server = winner.Server;
        Assert.All(results.Where(r => !r.IsBound), r => Assert.Equal(IpcBindStatus.InUse, r.Status));
        using var client = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        await client.ConnectAsync(new UnixDomainSocketEndPoint(path), TestContext.Current.CancellationToken);
    }

    [Fact]
    public void Bind_SocketIdentityUnavailable_FailsAndRemovesItsSocket()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("noid");

        var result = IpcUnixServer.Bind(path, null, _ => null);

        Assert.Equal(IpcBindStatus.Failed, result.Status);
        Assert.Null(result.Server);
        Assert.Equal(["s.sock.lock"], Directory.GetFileSystemEntries(Path.GetDirectoryName(path)!).Select(Path.GetFileName));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void Bind_StatCallMissingInTheLibc_FailsInsteadOfThrowing(bool wholeLibrary)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("nostat");

        TypeLoadException missing = wholeLibrary ? new DllNotFoundException() : new EntryPointNotFoundException();

        var result = IpcUnixServer.Bind(path, null, _ => throw missing);

        Assert.Equal(IpcBindStatus.Failed, result.Status);
        Assert.Equal(missing.GetType().Name, result.Detail);
        Assert.Equal(["s.sock.lock"], Directory.GetFileSystemEntries(Path.GetDirectoryName(path)!).Select(Path.GetFileName));
    }

    [Fact]
    public void Bind_RegularFileAtPath_IsRefusedAndKept()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("regular");
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, "mine");

        var result = IpcUnixServer.Bind(path);

        Assert.Equal(IpcBindStatus.Failed, result.Status);
        Assert.Equal("mine", File.ReadAllText(path));
    }

    [Fact]
    public async Task Bind_LiveSocketWithAFullBacklog_IsInUseAndKept()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("full");
        await using var first = IpcUnixServer.Bind(path).Server;
        List<Socket> held = [];
        try
        {
            for (var i = 0; i < 80; i++)
            {
                var client = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
                held.Add(client);
                using var cts = new CancellationTokenSource(100);
                try
                {
                    await client.ConnectAsync(new UnixDomainSocketEndPoint(path), cts.Token);
                }
                catch (Exception ex) when (ex is OperationCanceledException or SocketException) { }
            }

            var second = IpcUnixServer.Bind(path);

            Assert.Equal(IpcBindStatus.InUse, second.Status);
            Assert.True(File.Exists(path));
        }
        finally
        {
            foreach (var client in held)
                client.Dispose();
        }
    }

    [Fact]
    public void Bind_SymbolicLinkAtPath_IsRefusedAndTheTargetStays()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix symbolic links");
        var folder = Path.Combine(_root, "link");
        Directory.CreateDirectory(folder);
        var target = Path.Combine(_root, "target.txt");
        File.WriteAllText(target, "keep");
        var path = Path.Combine(folder, "s.sock");
        File.CreateSymbolicLink(path, target);

        var result = IpcUnixServer.Bind(path);

        Assert.Equal(IpcBindStatus.SymbolicLink, result.Status);
        Assert.Null(result.Server);
        Assert.Equal("keep", File.ReadAllText(target));
        Assert.NotNull(new FileInfo(path).LinkTarget);
    }

    [Fact]
    public void Bind_PathOf120Bytes_ReturnsPathTooLongWithoutTouchingTheDisk()
    {
        var path = Path.Combine(_root, "long", new string('x', 120 - _root.Length - 7), "s.sock");
        Assert.True(path.Length >= 120);

        var result = IpcUnixServer.Bind(path);

        Assert.Equal(IpcBindStatus.PathTooLong, result.Status);
        Assert.Null(result.Server);
        Assert.False(Directory.Exists(Path.Combine(_root, "long")));
    }

    [Fact]
    public void Bind_PathOneByteOverTheLimit_ReturnsPathTooLong()
    {
        var path = "/" + new string('y', IpcUnixServer.MaxPathBytes - 1);

        Assert.Equal(IpcBindStatus.PathTooLong, IpcUnixServer.Bind(path).Status);
    }

    [Fact]
    public async Task AcceptAsync_PeerNotAuthorized_IsClosedBeforeAnyByteIsRead()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("deny");
        var seen = 0;
        await using var server = IpcUnixServer.Bind(
            path,
            _ =>
            {
                Interlocked.Increment(ref seen);
                return false;
            }
        ).Server;
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        var accept = server!.AcceptAsync(cts.Token).AsTask();
        using var client = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        await client.ConnectAsync(new UnixDomainSocketEndPoint(path), TestContext.Current.CancellationToken);
        try
        {
            await client.SendAsync("secret"u8.ToArray(), TestContext.Current.CancellationToken);
        }
        catch (SocketException) { }

        var read = await ReceiveOrReset(client, TestContext.Current.CancellationToken);

        Assert.Equal(0, read);
        Assert.Equal(1, seen);
        Assert.False(accept.IsCompleted);
        await cts.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => accept);
    }

    [Fact]
    public async Task AcceptAsync_AuthorizerThrows_ClosesThePeer()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("throw");
        await using var server = IpcUnixServer.Bind(path, _ => throw new InvalidOperationException("x")).Server;
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        var accept = server!.AcceptAsync(cts.Token).AsTask();
        using var client = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        await client.ConnectAsync(new UnixDomainSocketEndPoint(path), TestContext.Current.CancellationToken);

        var read = await ReceiveOrReset(client, TestContext.Current.CancellationToken);

        Assert.Equal(0, read);
        await cts.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => accept);
    }

    [Fact]
    public async Task AcceptAsync_DeniedPeerThenAllowedPeer_ReturnsOnlyTheAllowedStream()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("mix");
        var calls = 0;
        await using var server = IpcUnixServer.Bind(path, _ => Interlocked.Increment(ref calls) > 1).Server;
        var accept = server!.AcceptAsync(TestContext.Current.CancellationToken).AsTask();
        using var denied = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        await denied.ConnectAsync(new UnixDomainSocketEndPoint(path), TestContext.Current.CancellationToken);
        Assert.Equal(0, await ReceiveOrReset(denied, TestContext.Current.CancellationToken));
        using var allowed = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        await allowed.ConnectAsync(new UnixDomainSocketEndPoint(path), TestContext.Current.CancellationToken);

        await using var stream = await accept;
        await allowed.SendAsync("hi"u8.ToArray(), TestContext.Current.CancellationToken);
        var buffer = new byte[2];
        await stream.ReadExactlyAsync(buffer, TestContext.Current.CancellationToken);

        Assert.Equal("hi"u8.ToArray(), buffer);
    }

    [Fact]
    public async Task IpcConnector_ConnectsToTheServerAndPassesItsOwnChecks()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("conn");
        await using var server = IpcUnixServer.Bind(path).Server;
        var accept = server!.AcceptAsync(TestContext.Current.CancellationToken).AsTask();

        await using var client = await new IpcConnector(new FixedResolver(path)).ConnectAsync("p", TestContext.Current.CancellationToken);
        await using var served = await accept;
        await client.WriteAsync("ping"u8.ToArray(), TestContext.Current.CancellationToken);
        var buffer = new byte[4];
        await served.ReadExactlyAsync(buffer, TestContext.Current.CancellationToken);

        Assert.Equal("ping"u8.ToArray(), buffer);
    }

    [Fact]
    public async Task DisposeAsync_RemovesTheSocketFileAndCancelsPendingAccept()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("dispose");
        var server = IpcUnixServer.Bind(path).Server!;
        var accept = server.AcceptAsync(TestContext.Current.CancellationToken).AsTask();

        await server.DisposeAsync();
        await server.DisposeAsync();

        Assert.False(File.Exists(path));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => accept);
    }

    private sealed class FixedResolver(string path) : IIpcEndpointResolver
    {
        public string SocketPath(string plugin) => path;
    }

    [Fact]
    public async Task Dispose_PathNowHoldsAnotherServersSocket_LeavesThatSocketInPlace()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("replace");
        var first = IpcUnixServer.Bind(path).Server!;
        File.Delete(path);
        await using var second = IpcUnixServer.Bind(path).Server!;

        await first.DisposeAsync();

        Assert.True(UnixFileType.IsSocket(path));
    }

    [Fact]
    public async Task Dispose_PathNowHoldsARegularFile_LeavesTheFileInPlace()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("file");
        var server = IpcUnixServer.Bind(path).Server!;
        File.Delete(path);
        File.WriteAllText(path, "keep");

        await server.DisposeAsync();

        Assert.Equal("keep", File.ReadAllText(path));
    }

    [Fact]
    public async Task Dispose_AnotherProcessHoldsTheLock_WaitsBeforeItTouchesThePath()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("wait");
        var server = IpcUnixServer.Bind(path).Server!;
        Task disposing;
        using (new FileStream(IpcUnixServer.LockPath(path), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
        {
            disposing = server.DisposeAsync().AsTask();
            await Task.Delay(200, TestContext.Current.CancellationToken);

            Assert.False(disposing.IsCompleted);
            Assert.True(UnixFileType.IsSocket(path));
        }

        await disposing;

        Assert.False(File.Exists(path));
    }

    [Fact]
    public async Task Dispose_LockHeldPastTheLimit_NeverTouchesTheReplacement()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "folder events are proven on Linux");
        var path = SocketIn("late");
        var server = IpcUnixServer.Bind(path).Server!;
        using var held = new FileStream(IpcUnixServer.LockPath(path), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        File.Delete(path);
        File.WriteAllText(path, "keep");
        List<string> touched = [];
        void Note(object _, FileSystemEventArgs e)
        {
            lock (touched)
                touched.Add($"{e.ChangeType} {e.Name}");
        }
        using var watcher = new FileSystemWatcher(Path.GetDirectoryName(path)!);
        watcher.Renamed += Note;
        watcher.Deleted += Note;
        watcher.EnableRaisingEvents = true;

        await server.DisposeAsync();
        await Task.Delay(200, TestContext.Current.CancellationToken);

        lock (touched)
            Assert.Empty(touched);
        Assert.Equal("keep", File.ReadAllText(path));
    }

    [Fact]
    public async Task Dispose_LockHeldPastTheLimit_LeavesADeadSocketThatTheNextBindReplaces()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("left");
        var server = IpcUnixServer.Bind(path).Server!;
        using (new FileStream(IpcUnixServer.LockPath(path), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
            await server.DisposeAsync();

        Assert.True(UnixFileType.IsSocket(path));
        var next = IpcUnixServer.Bind(path);
        await using var replacement = next.Server;
        Assert.Equal(IpcBindStatus.Bound, next.Status);
    }

    [Fact]
    public async Task Bind_FreshPath_LeavesOnlyTheSocketAndItsLockInTheFolder()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("tidy");

        await using var server = IpcUnixServer.Bind(path).Server;

        Assert.Equal(["s.sock", "s.sock.lock"], Directory.GetFileSystemEntries(Path.GetDirectoryName(path)!).Select(Path.GetFileName).Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task Bind_PathOfExactlyTheLimit_IsServed()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var folder = Path.Combine(_root, "max");
        var path = Path.Combine(folder, new string('n', IpcUnixServer.MaxPathBytes - 2 - folder.Length));

        var result = IpcUnixServer.Bind(path);
        await using var server = result.Server;

        Assert.Equal(IpcBindStatus.Bound, result.Status);
        using var client = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        await client.ConnectAsync(new UnixDomainSocketEndPoint(path), TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task Dispose_PathStillHoldsTheOwnSocket_RemovesIt()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("own");
        var server = IpcUnixServer.Bind(path).Server!;

        await server.DisposeAsync();

        Assert.False(File.Exists(path));
    }

    [Fact]
    public void IsSocket_SocketFileAndRegularFileAndFolder_AreTold()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var path = SocketIn("kinds");
        using var bound = IpcUnixServer.Bind(path).Server!.AsDisposable();
        var file = Path.Combine(_root, "plain");
        File.WriteAllText(file, "x");

        Assert.True(UnixFileType.IsSocket(path));
        Assert.False(UnixFileType.IsSocket(file));
        Assert.False(UnixFileType.IsSocket(_root));
    }

    [Fact]
    public void TryIdentity_SameSocketTwice_IsEqualAndAnotherSocketDiffers()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var first = SocketIn("id1");
        var second = SocketIn("id2");
        using var a = IpcUnixServer.Bind(first).Server!.AsDisposable();
        using var b = IpcUnixServer.Bind(second).Server!.AsDisposable();

        Assert.True(UnixFileType.TryIdentity(first, out var one));
        Assert.True(UnixFileType.TryIdentity(first, out var again));
        Assert.True(UnixFileType.TryIdentity(second, out var other));
        Assert.Equal(one, again);
        Assert.NotEqual(one, other);
    }
}

file static class ServerDisposal
{
    public static IDisposable AsDisposable(this IpcUnixServer server) => new Wrapper(server);

    private sealed class Wrapper(IpcUnixServer server) : IDisposable
    {
        public void Dispose() => server.DisposeAsync().AsTask().GetAwaiter().GetResult();
    }
}

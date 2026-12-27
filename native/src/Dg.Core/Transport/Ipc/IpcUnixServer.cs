using System.Net.Sockets;
using System.Text;

namespace Dg.Core.Transport.Ipc;

public enum IpcBindStatus
{
    Bound,
    PathTooLong,
    SymbolicLink,
    InUse,
    Failed,
}

public sealed record IpcBindResult(IpcBindStatus Status, IpcUnixServer? Server, string? Detail = null)
{
    public bool IsBound => Status == IpcBindStatus.Bound;
}

public sealed class IpcUnixServer : IAsyncDisposable
{
    private const UnixFileMode DirectoryMode = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute;
    private const UnixFileMode SocketMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
    private const int ProbeTimeoutMs = 500;
    private const int Backlog = 32;
    private const int LockWaitMs = 2000;
    private const int LockRetryMs = 20;
    private const int LinuxWouldBlock = 11;
    private const int BsdWouldBlock = 35;

    private readonly Socket _listener;
    private readonly Func<Socket, bool> _authorize;
    private readonly CancellationTokenSource _stop = new();
    private readonly UnixFileType.SocketIdentity _identity;
    private int _disposed;

    private IpcUnixServer(Socket listener, string path, UnixFileType.SocketIdentity identity, Func<Socket, bool> authorize)
    {
        _listener = listener;
        _identity = identity;
        Path = path;
        _authorize = authorize;
    }

    public string Path { get; }

    public static int MaxPathBytes => OperatingSystem.IsMacOS() || OperatingSystem.IsFreeBSD() ? 104 : 108;

    internal static string LockPath(string path) => $"{path}.lock";

    public static IpcBindResult Bind(string path, Func<Socket, bool>? authorizePeer = null) =>
        Bind(path, authorizePeer, static bound => UnixFileType.TryIdentity(bound, out var identity) ? identity : null);

    internal static IpcBindResult Bind(
        string path,
        Func<Socket, bool>? authorizePeer,
        Func<string, UnixFileType.SocketIdentity?> identify
    )
    {
        ArgumentException.ThrowIfNullOrEmpty(path);
        if (Encoding.UTF8.GetByteCount(path) + 1 > MaxPathBytes)
            return new(IpcBindStatus.PathTooLong, null, $"the limit is {MaxPathBytes - 1} bytes");
        if (OperatingSystem.IsWindows())
            return new(IpcBindStatus.Failed, null, "unix sockets are not served on this OS");

        try
        {
            var folder = System.IO.Path.GetDirectoryName(System.IO.Path.GetFullPath(path))!;
            Directory.CreateDirectory(folder, DirectoryMode);
            File.SetUnixFileMode(folder, DirectoryMode);

            using var gate = WaitForLock(path);
            if (gate is null)
                return new(IpcBindStatus.InUse, null, "another process holds the socket lock");

            var info = new FileInfo(path);
            if (info.LinkTarget is not null)
                return new(IpcBindStatus.SymbolicLink, null);
            if (Directory.Exists(path))
                return new(IpcBindStatus.Failed, null, "the path is a folder");
            if (info.Exists)
            {
                if (!UnixFileType.IsSocket(path))
                    return new(IpcBindStatus.Failed, null, "the path is not a socket");
                if (IsLive(path))
                    return new(IpcBindStatus.InUse, null);
                File.Delete(path);
            }

            var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
            var created = false;
            UnixFileType.SocketIdentity identity;
            try
            {
                socket.Bind(new UnixDomainSocketEndPoint(path));
                created = true;
                File.SetUnixFileMode(path, SocketMode);
                identity = identify(path) ?? throw new IOException("socket identity is unavailable");
                socket.Listen(Backlog);
            }
            catch
            {
                socket.Dispose();
                if (created)
                    TryDelete(path);
                throw;
            }
            return new(IpcBindStatus.Bound, new IpcUnixServer(socket, path, identity, authorizePeer ?? PeerCredentials.IsCurrentUser));
        }
        catch (SocketException ex) when (ex.SocketErrorCode == SocketError.AddressAlreadyInUse)
        {
            return new(IpcBindStatus.InUse, null);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or SocketException or ArgumentException)
        {
            return new(IpcBindStatus.Failed, null, ex.GetType().Name);
        }
    }

    public async ValueTask<Stream> AcceptAsync(CancellationToken ct)
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, _stop.Token);
        while (true)
        {
            Socket client;
            try
            {
                client = await _listener.AcceptAsync(linked.Token).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is ObjectDisposedException or SocketException && _stop.IsCancellationRequested)
            {
                throw new OperationCanceledException(_stop.Token);
            }
            if (Authorized(client))
                return new NetworkStream(client, ownsSocket: true);
            client.Dispose();
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
            return;
        await _stop.CancelAsync().ConfigureAwait(false);
        using var gate = await WaitForLockAsync(Path).ConfigureAwait(false);
        var aside = SetForeignAside();
        _listener.Dispose();
        if (aside is not null)
            TryRestore(aside);
        else if (OwnsPath())
            TryDelete(Path);
        _stop.Dispose();
    }

    private bool OwnsPath() => UnixFileType.TryIdentity(Path, out var now) && now == _identity;

    private static FileStream? WaitForLock(string path)
    {
        var giveUp = Environment.TickCount64 + LockWaitMs;
        while (true)
        {
            try
            {
                return OpenLock(path);
            }
            catch (IOException ex) when (IsHeld(ex))
            {
                if (Environment.TickCount64 >= giveUp)
                    return null;
                Thread.Sleep(LockRetryMs);
            }
        }
    }

    private static async ValueTask<FileStream?> WaitForLockAsync(string path)
    {
        var giveUp = Environment.TickCount64 + LockWaitMs;
        while (true)
        {
            try
            {
                return OpenLock(path);
            }
            catch (IOException ex) when (IsHeld(ex))
            {
                if (Environment.TickCount64 >= giveUp)
                    return null;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                return null;
            }
            await Task.Delay(LockRetryMs).ConfigureAwait(false);
        }
    }

    private static FileStream OpenLock(string path)
    {
        var options = new FileStreamOptions
        {
            Mode = FileMode.OpenOrCreate,
            Access = FileAccess.ReadWrite,
            Share = FileShare.None,
        };
        if (!OperatingSystem.IsWindows())
            options.UnixCreateMode = SocketMode;
        return new FileStream(LockPath(path), options);
    }

    private static bool IsHeld(IOException ex) => ex.HResult == (OperatingSystem.IsLinux() ? LinuxWouldBlock : BsdWouldBlock);

    private string? SetForeignAside()
    {
        if (OwnsPath())
            return null;
        if (!File.Exists(Path) && !Directory.Exists(Path) && new FileInfo(Path).LinkTarget is null)
            return null;
        var aside = $"{Path}.keep.{Guid.NewGuid():N}";
        try
        {
            if (Directory.Exists(Path))
                Directory.Move(Path, aside);
            else
                File.Move(Path, aside);
            return aside;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private void TryRestore(string aside)
    {
        try
        {
            if (Directory.Exists(aside))
                Directory.Move(aside, Path);
            else
                File.Move(aside, Path);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
    }

    private bool Authorized(Socket client)
    {
        try
        {
            return _authorize(client);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return false;
        }
    }

    private static bool IsLive(string path)
    {
        using var probe = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        try
        {
            using var timeout = new CancellationTokenSource(ProbeTimeoutMs);
            probe.ConnectAsync(new UnixDomainSocketEndPoint(path), timeout.Token).AsTask().GetAwaiter().GetResult();
            return true;
        }
        catch (SocketException ex) when (ex.SocketErrorCode is SocketError.ConnectionRefused)
        {
            return false;
        }
        catch (OperationCanceledException)
        {
            return true;
        }
        catch (SocketException)
        {
            return true;
        }
    }

    private static void TryDelete(string path)
    {
        try
        {
            File.Delete(path);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
    }
}

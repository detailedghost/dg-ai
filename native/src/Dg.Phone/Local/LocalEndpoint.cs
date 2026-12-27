using System.IO.Pipes;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;
using Dg.Core.Transport.Ipc;

namespace Dg.Phone.Local;

internal interface ILocalAcceptor : IAsyncDisposable
{
    ValueTask<Stream> AcceptAsync(CancellationToken ct);
}

internal static class LocalEndpoint
{
    public const string SocketFile = "listener.sock";

    public static string SocketPath(string phoneRoot) => Path.Join(phoneRoot, SocketFile);

    public static string PipeName(string phoneRoot)
    {
        var full = Path.GetFullPath(phoneRoot).TrimEnd(Path.DirectorySeparatorChar).ToUpperInvariant();
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(full));
        return $"dg-phone-{Convert.ToHexStringLower(hash.AsSpan(0, 16))}";
    }

    public static ILocalAcceptor? Open(string phoneRoot, Action<string> log)
    {
        if (OperatingSystem.IsWindows())
            return OpenPipe(PipeName(phoneRoot), log);
        var bound = IpcUnixServer.Bind(SocketPath(phoneRoot));
        if (bound.Server is { } server)
            return new UnixAcceptor(server);
        log($"phone: local socket is off: {Reason(bound)}");
        return null;
    }

    [SupportedOSPlatform("windows")]
    private static PipeAcceptor? OpenPipe(string name, Action<string> log)
    {
        try
        {
            return new PipeAcceptor(first => IpcPipeServer.CreateNamed(name, first));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            log($"phone: local socket is off: the pipe is taken or refused ({e.GetType().Name})");
            return null;
        }
    }

    private static string Reason(IpcBindResult bound) =>
        bound.Status switch
        {
            IpcBindStatus.PathTooLong => $"the path is too long ({bound.Detail})",
            IpcBindStatus.SymbolicLink => "the path is a symbolic link",
            IpcBindStatus.InUse => bound.Detail ?? "another process answers on the path",
            _ => bound.Detail ?? "bind failed",
        };

    public static ValueTask<Stream> ConnectAsync(string phoneRoot, CancellationToken ct) =>
        OperatingSystem.IsWindows()
            ? ConnectPipe(phoneRoot, ct)
            : new IpcConnector(new FixedResolver(SocketPath(phoneRoot))).ConnectAsync("phone", ct);

    [SupportedOSPlatform("windows")]
    private static ValueTask<Stream> ConnectPipe(string phoneRoot, CancellationToken ct) =>
        IpcConnector.ConnectNamedPipeAsync(PipeName(phoneRoot), ct);

    private sealed class FixedResolver(string path) : IIpcEndpointResolver
    {
        public string SocketPath(string plugin) => path;
    }

    private sealed class UnixAcceptor(IpcUnixServer server) : ILocalAcceptor
    {
        public ValueTask<Stream> AcceptAsync(CancellationToken ct) => server.AcceptAsync(ct);

        public ValueTask DisposeAsync() => server.DisposeAsync();
    }
}

internal sealed class PipeAcceptor : ILocalAcceptor
{
    private readonly Func<bool, NamedPipeServerStream> _create;
    private readonly Lock _gate = new();
    private NamedPipeServerStream? _next;
    private bool _disposed;

    public PipeAcceptor(Func<bool, NamedPipeServerStream> create)
    {
        _create = create;
        _next = create(true);
    }

    public async ValueTask<Stream> AcceptAsync(CancellationToken ct)
    {
        NamedPipeServerStream? pipe;
        lock (_gate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            pipe = _next;
        }
        if (pipe is null)
        {
            pipe = _create(false);
            if (!await TryOfferAsync(pipe).ConfigureAwait(false))
                throw new ObjectDisposedException(nameof(PipeAcceptor));
        }
        try
        {
            await pipe.WaitForConnectionAsync(ct).ConfigureAwait(false);
        }
        catch
        {
            Take();
            await pipe.DisposeAsync().ConfigureAwait(false);
            throw;
        }
        Take();
        try
        {
            await TryOfferAsync(_create(false)).ConfigureAwait(false);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        return pipe;
    }

    public async ValueTask DisposeAsync()
    {
        NamedPipeServerStream? pending;
        lock (_gate)
        {
            _disposed = true;
            pending = _next;
            _next = null;
        }
        if (pending is not null)
            await pending.DisposeAsync().ConfigureAwait(false);
    }

    private void Take()
    {
        lock (_gate)
            _next = null;
    }

    private async ValueTask<bool> TryOfferAsync(NamedPipeServerStream pipe)
    {
        lock (_gate)
        {
            if (!_disposed)
            {
                _next = pipe;
                return true;
            }
        }
        await pipe.DisposeAsync().ConfigureAwait(false);
        return false;
    }
}

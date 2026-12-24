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
            return new PipeAcceptor(name);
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
            IpcBindStatus.InUse => "another process answers on the path",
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

    [SupportedOSPlatform("windows")]
    private sealed class PipeAcceptor : ILocalAcceptor
    {
        private readonly string _name;
        private NamedPipeServerStream? _next;
        private bool _disposed;

        public PipeAcceptor(string name)
        {
            _name = name;
            _next = IpcPipeServer.CreateNamed(name, firstInstance: true);
        }

        public async ValueTask<Stream> AcceptAsync(CancellationToken ct)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            var pipe = _next ?? IpcPipeServer.CreateNamed(_name);
            _next = pipe;
            try
            {
                await pipe.WaitForConnectionAsync(ct).ConfigureAwait(false);
            }
            catch
            {
                _next = null;
                await pipe.DisposeAsync().ConfigureAwait(false);
                throw;
            }
            _next = null;
            if (_disposed)
                return pipe;
            try
            {
                _next = IpcPipeServer.CreateNamed(_name);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            return pipe;
        }

        public async ValueTask DisposeAsync()
        {
            _disposed = true;
            var pending = _next;
            _next = null;
            if (pending is not null)
                await pending.DisposeAsync().ConfigureAwait(false);
        }
    }
}

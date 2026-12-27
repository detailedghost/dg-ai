using System.IO.Pipes;
using System.Net.Sockets;
using System.Security.AccessControl;
using System.Security.Principal;
using Dg.Core.Errors;
using Dg.Core.Transport.Http;

namespace Dg.Core.Transport.Ipc;

public sealed class IpcConnector(IIpcEndpointResolver resolver)
{
    private const int ConnectTimeoutMs = 1000;

    public static string WindowsPipeName(string plugin) => $"dg-plugin-{plugin}";

    public ValueTask<Stream> ConnectAsync(string plugin, CancellationToken ct)
    {
        ArgumentException.ThrowIfNullOrEmpty(plugin);
        return OperatingSystem.IsWindows() ? ConnectPipeAsync(plugin, ct) : ConnectSocketAsync(resolver.SocketPath(plugin), ct);
    }

    private static async ValueTask<Stream> ConnectSocketAsync(string path, CancellationToken ct)
    {
        PeerCredentials.VerifySocketFile(path);
        var endpoint = EndpointAt(path);
        var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(ConnectTimeoutMs);
            await socket.ConnectAsync(endpoint, timeout.Token).ConfigureAwait(false);
            PeerCredentials.VerifyPeer(socket, path);
            return new NetworkStream(socket, ownsSocket: true);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            socket.Dispose();
            throw TimedOut(path);
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    private static UnixDomainSocketEndPoint EndpointAt(string path)
    {
        try
        {
            return new(path);
        }
        catch (ArgumentOutOfRangeException)
        {
            throw new DgError(path, null, "ipc-path-too-long", "socket path is too long for this OS", "use a shorter folder for the socket").ToException();
        }
    }

    [System.Runtime.Versioning.SupportedOSPlatform("windows")]
    private static ValueTask<Stream> ConnectPipeAsync(string plugin, CancellationToken ct) =>
        ConnectNamedPipeAsync(WindowsPipeName(plugin), ct);

    [System.Runtime.Versioning.SupportedOSPlatform("windows")]
    public static async ValueTask<Stream> ConnectNamedPipeAsync(string name, CancellationToken ct)
    {
        ArgumentException.ThrowIfNullOrEmpty(name);
        var pipe = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);
        try
        {
            await pipe.ConnectAsync(ConnectTimeoutMs, ct).ConfigureAwait(false);
            VerifyPipeAcl(pipe, name);
            return pipe;
        }
        catch (TimeoutException)
        {
            await pipe.DisposeAsync().ConfigureAwait(false);
            throw TimedOut(name);
        }
        catch
        {
            await pipe.DisposeAsync().ConfigureAwait(false);
            throw;
        }
    }

    private static PluginTransportException TimedOut(string endpoint) =>
        new(
            PluginTransportCodes.Timeout,
            $"{endpoint}: connect timed out after {ConnectTimeoutMs} ms. Next: check that the plugin is running."
        );

    [System.Runtime.Versioning.SupportedOSPlatform("windows")]
    private static void VerifyPipeAcl(NamedPipeClientStream pipe, string name)
    {
        var user = WindowsIdentity.GetCurrent().User!.Value;
        var security = pipe.GetAccessControl();
        var owner = (security.GetOwner(typeof(SecurityIdentifier)) as SecurityIdentifier)?.Value;
        var rules = new List<(string, bool)>();
        foreach (PipeAccessRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier)))
            rules.Add((rule.IdentityReference.Value, rule.AccessControlType == AccessControlType.Allow));
        if (!PipeAclPolicy.IsUserOnly(user, owner, rules))
            throw new DgError(
                $@"\\.\pipe\{name}",
                null,
                "ipc-insecure",
                "pipe access list grants access to other users",
                "create the pipe with PipeOptions.CurrentUserOnly or a user-only ACL"
            ).ToException();
    }
}

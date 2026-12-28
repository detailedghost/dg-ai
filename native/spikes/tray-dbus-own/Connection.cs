using System.Net.Sockets;
using System.Text;

namespace Dg.Spikes.OwnDBus;

public sealed class DBusConnection : IAsyncDisposable
{
    private readonly Socket socket;
    private readonly NetworkStream stream;
    private readonly SemaphoreSlim writeLock = new(1, 1);
    private readonly Dictionary<uint, TaskCompletionSource<Message>> pending = [];
    private readonly CancellationTokenSource stop = new();
    private Task? reader;
    private uint serial;

    private DBusConnection(Socket socket)
    {
        this.socket = socket;
        stream = new NetworkStream(socket, ownsSocket: false);
    }

    public string? UniqueName { get; private set; }

    public Func<Message, ValueTask<Message?>>? OnCall { get; set; }

    public Action<Message>? OnSignal { get; set; }

    public Task Closed => reader ?? Task.CompletedTask;

    public static async Task<DBusConnection> ConnectAsync(string? address, CancellationToken ct)
    {
        var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        try
        {
            await socket.ConnectAsync(new UnixDomainSocketEndPoint(ResolveSocketPath(address)), ct);
            var connection = new DBusConnection(socket);
            await connection.AuthenticateAsync(ct);
            connection.reader = Task.Run(() => connection.ReadLoopAsync());
            var hello = await connection.CallAsync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "Hello", "", [], ct);
            var r = hello.BodyReader();
            connection.UniqueName = r.String();
            return connection;
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    public static string ResolveSocketPath(string? address)
    {
        address ??= Environment.GetEnvironmentVariable("DBUS_SESSION_BUS_ADDRESS");
        if (string.IsNullOrEmpty(address))
        {
            return Path.Join(Environment.GetEnvironmentVariable("XDG_RUNTIME_DIR") ?? "/run/user/" + Environment.GetEnvironmentVariable("UID"), "bus");
        }
        foreach (var candidate in address.Split(';'))
        {
            if (!candidate.StartsWith("unix:", StringComparison.Ordinal))
            {
                continue;
            }
            foreach (var pair in candidate[5..].Split(','))
            {
                if (pair.StartsWith("path=", StringComparison.Ordinal))
                {
                    return pair[5..];
                }
                if (pair.StartsWith("abstract=", StringComparison.Ordinal))
                {
                    return "\0" + pair[9..];
                }
            }
        }
        throw new InvalidOperationException("no usable unix session bus address");
    }

    public async Task<Message> CallAsync(string destination, string path, string iface, string member, string signature, byte[] body, CancellationToken ct)
    {
        var id = Interlocked.Increment(ref serial);
        var tcs = new TaskCompletionSource<Message>(TaskCreationOptions.RunContinuationsAsynchronously);
        lock (pending)
        {
            pending[id] = tcs;
        }
        await SendAsync(new Message(MessageKind.Call, id, path, iface, member, null, null, destination, null, signature, body), ct);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        await using var registration = timeout.Token.Register(() => tcs.TrySetCanceled());
        var reply = await tcs.Task;
        if (reply.Kind == MessageKind.Error)
        {
            throw new InvalidOperationException($"{reply.ErrorName} on {member}");
        }
        return reply;
    }

    public Task SignalAsync(string path, string iface, string member, string signature, byte[] body, CancellationToken ct) =>
        SendAsync(new Message(MessageKind.Signal, Interlocked.Increment(ref serial), path, iface, member, null, null, null, null, signature, body), ct);

    public Task ReplyAsync(Message call, string signature, byte[] body, CancellationToken ct) =>
        SendAsync(new Message(MessageKind.Return, Interlocked.Increment(ref serial), null, null, null, null, call.Serial, call.Sender, null, signature, body), ct);

    public Task ReplyErrorAsync(Message call, string name, CancellationToken ct) =>
        SendAsync(new Message(MessageKind.Error, Interlocked.Increment(ref serial), null, null, null, name, call.Serial, call.Sender, null, "", []), ct);

    public async Task<bool> RequestNameAsync(string name, CancellationToken ct)
    {
        var w = new DBusWriter();
        w.String(name);
        w.UInt32(4);
        var reply = await CallAsync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName", "su", w.Span.ToArray(), ct);
        var r = reply.BodyReader();
        return r.UInt32() is 1 or 4;
    }

    public async Task AddMatchAsync(string rule, CancellationToken ct)
    {
        var w = new DBusWriter();
        w.String(rule);
        await CallAsync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "AddMatch", "s", w.Span.ToArray(), ct);
    }

    public async ValueTask DisposeAsync()
    {
        await stop.CancelAsync();
        socket.Dispose();
        if (reader is not null)
        {
            try
            {
                await reader;
            }
            catch (Exception ex) when (ex is IOException or ObjectDisposedException or OperationCanceledException or SocketException) { }
        }
        stop.Dispose();
    }

    private async Task SendAsync(Message message, CancellationToken ct)
    {
        var bytes = message.Encode();
        await writeLock.WaitAsync(ct);
        try
        {
            await stream.WriteAsync(bytes, ct);
        }
        finally
        {
            writeLock.Release();
        }
    }

    private async Task AuthenticateAsync(CancellationToken ct)
    {
        var uid = Dg.Spikes.OwnDBus.Identity.Uid();
        var hex = Convert.ToHexString(Encoding.ASCII.GetBytes(uid.ToString())).ToLowerInvariant();
        await stream.WriteAsync(Encoding.ASCII.GetBytes($"\0AUTH EXTERNAL {hex}\r\n"), ct);
        var line = await ReadLineAsync(ct);
        if (!line.StartsWith("OK", StringComparison.Ordinal))
        {
            throw new InvalidOperationException("bus refused EXTERNAL authentication");
        }
        await stream.WriteAsync(Encoding.ASCII.GetBytes("BEGIN\r\n"), ct);
    }

    private async Task<string> ReadLineAsync(CancellationToken ct)
    {
        var sb = new StringBuilder();
        var one = new byte[1];
        while (true)
        {
            if (await stream.ReadAsync(one, ct) == 0)
            {
                throw new EndOfStreamException();
            }
            if (one[0] == (byte)'\n')
            {
                return sb.ToString().TrimEnd('\r');
            }
            sb.Append((char)one[0]);
        }
    }

    private async Task ReadLoopAsync()
    {
        var ct = stop.Token;
        var prefix = new byte[16];
        try
        {
            while (!ct.IsCancellationRequested)
            {
                await stream.ReadExactlyAsync(prefix, ct);
                var bodyLength = BitConverter.ToUInt32(prefix, 4);
                var fieldsLength = BitConverter.ToUInt32(prefix, 12);
                var headerEnd = (16 + (int)fieldsLength + 7) & ~7;
                var all = new byte[headerEnd + (int)bodyLength];
                prefix.CopyTo(all, 0);
                await stream.ReadExactlyAsync(all.AsMemory(16), ct);
                await DispatchAsync(Message.Decode(all), ct);
            }
        }
        catch (Exception ex) when (ex is not (OperationCanceledException or ObjectDisposedException or IOException or System.Net.Sockets.SocketException))
        {
            Console.Error.WriteLine($"dbus read loop: {ex}");
            throw;
        }
        finally
        {
            lock (pending)
            {
                foreach (var waiter in pending.Values)
                {
                    waiter.TrySetCanceled();
                }
                pending.Clear();
            }
        }
    }

    private async Task DispatchAsync(Message message, CancellationToken ct)
    {
        switch (message.Kind)
        {
            case MessageKind.Return or MessageKind.Error:
                TaskCompletionSource<Message>? waiter;
                lock (pending)
                {
                    pending.Remove(message.ReplySerial ?? 0, out waiter);
                }
                waiter?.TrySetResult(message);
                break;
            case MessageKind.Signal:
                OnSignal?.Invoke(message);
                break;
            case MessageKind.Call when OnCall is { } handler:
                var reply = await handler(message);
                if ((message.Flags & Message.NoReplyExpected) == 0)
                {
                    await (reply is null ? ReplyErrorAsync(message, "org.freedesktop.DBus.Error.UnknownMethod", ct) : SendAsync(reply with { Serial = Interlocked.Increment(ref serial) }, ct));
                }
                break;
        }
    }
}

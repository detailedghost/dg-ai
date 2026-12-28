using System.Runtime.InteropServices;
using System.Text;

namespace Dg.Spikes.Wayland;

public delegate void WlEventHandler(uint opcode, ReadOnlySpan<byte> args, Queue<int> fds);

public sealed unsafe class WaylandConnection : IDisposable
{
    private readonly int fd;
    private readonly Dictionary<uint, WlEventHandler> handlers = [];
    private byte[] pending = new byte[8192];
    private int pendingLength;
    private uint nextId = 2;

    private readonly int wakeRead;
    private readonly int wakeWrite;

    public WaylandConnection(int fd)
    {
        this.fd = fd;
        var pair = stackalloc int[2];
        if (WaylandLibc.pipe2(pair, 0x80000 | 0x800) != 0)
        {
            throw new IOException("pipe2 failed");
        }
        wakeRead = pair[0];
        wakeWrite = pair[1];
    }

    public void Wake()
    {
        byte one = 1;
        WaylandLibc.write(wakeWrite, &one, 1);
    }

    public bool Closed { get; private set; }

    public Action<uint, uint, string>? OnProtocolError { get; set; }

    public static WaylandConnection Connect(string? display = null)
    {
        display ??= Environment.GetEnvironmentVariable("WAYLAND_DISPLAY") ?? "wayland-0";
        var path = Path.IsPathRooted(display) ? display : Path.Join(Environment.GetEnvironmentVariable("XDG_RUNTIME_DIR"), display);
        var fd = WaylandLibc.socket(WaylandLibc.AfUnix, WaylandLibc.SockStream | WaylandLibc.SockCloexec, 0);
        if (fd < 0)
        {
            throw new IOException("socket failed");
        }
        var bytes = Encoding.UTF8.GetBytes(path);
        if (bytes.Length > 107)
        {
            WaylandLibc.close(fd);
            throw new IOException("socket path too long");
        }
        var address = stackalloc byte[110];
        new Span<byte>(address, 110).Clear();
        address[0] = (byte)WaylandLibc.AfUnix;
        bytes.CopyTo(new Span<byte>(address + 2, 108));
        if (WaylandLibc.connect(fd, address, (uint)(2 + bytes.Length + 1)) != 0)
        {
            WaylandLibc.close(fd);
            throw new IOException($"cannot connect to {display}");
        }
        return new WaylandConnection(fd);
    }

    public uint NewId(WlEventHandler? handler = null)
    {
        var id = nextId++;
        if (handler is not null)
        {
            handlers[id] = handler;
        }
        return id;
    }

    public void SetHandler(uint id, WlEventHandler handler) => handlers[id] = handler;

    public void Forget(uint id) => handlers.Remove(id);

    public void Send(uint objectId, ushort opcode, WireWriter? args = null, int passFd = -1)
    {
        var body = args is null ? ReadOnlySpan<byte>.Empty : args.Span;
        var packet = new byte[8 + body.Length];
        BitConverter.TryWriteBytes(packet.AsSpan(0, 4), objectId);
        BitConverter.TryWriteBytes(packet.AsSpan(4, 4), (uint)((packet.Length << 16) | opcode));
        body.CopyTo(packet.AsSpan(8));
        SendRaw(packet, passFd);
    }

    public int PumpOnce(int timeoutMs)
    {
        if (Closed)
        {
            throw new IOException("connection closed");
        }
        var polls = stackalloc WaylandLibc.PollFd[2];
        polls[0] = new WaylandLibc.PollFd { Fd = fd, Events = WaylandLibc.PollIn };
        polls[1] = new WaylandLibc.PollFd { Fd = wakeRead, Events = WaylandLibc.PollIn };
        var ready = WaylandLibc.poll(polls, 2, timeoutMs);
        if (ready <= 0)
        {
            return 0;
        }
        if ((polls[1].Revents & WaylandLibc.PollIn) != 0)
        {
            var drain = stackalloc byte[64];
            WaylandLibc.read(wakeRead, drain, 64);
        }
        if ((polls[0].Revents & (WaylandLibc.PollIn | WaylandLibc.PollHup)) == 0)
        {
            return 0;
        }
        var count = 0;
        var fds = new Queue<int>();
        var space = pending.Length - pendingLength;
        if (space < 4096)
        {
            Array.Resize(ref pending, pending.Length * 2);
            space = pending.Length - pendingLength;
        }
        var control = stackalloc byte[256];
        long received;
        fixed (byte* target = pending)
        {
            var iov = new WaylandLibc.IoVec { Base = target + pendingLength, Length = (nuint)space };
            var message = new WaylandLibc.MsgHdr { Iov = &iov, IovLength = 1, Control = control, ControlLength = 256 };
            received = WaylandLibc.recvmsg(fd, &message, WaylandLibc.MsgDontWait | WaylandLibc.MsgCmsgCloexec);
            if (received > 0)
            {
                CollectFds(&message, fds);
            }
        }
        if (received == 0)
        {
            Closed = true;
            throw new IOException("compositor closed the connection");
        }
        if (received < 0)
        {
            return 0;
        }
        pendingLength += (int)received;
        var offset = 0;
        while (pendingLength - offset >= 8)
        {
            var header = BitConverter.ToUInt32(pending, offset + 4);
            var size = (int)(header >> 16);
            if (size < 8 || pendingLength - offset < size)
            {
                break;
            }
            var objectId = BitConverter.ToUInt32(pending, offset);
            var opcode = (uint)(header & 0xffff);
            Dispatch(objectId, opcode, pending.AsSpan(offset + 8, size - 8), fds);
            offset += size;
            count++;
        }
        Buffer.BlockCopy(pending, offset, pending, 0, pendingLength - offset);
        pendingLength -= offset;
        while (fds.Count > 0)
        {
            WaylandLibc.close(fds.Dequeue());
        }
        return count;
    }

    public void Pump(int timeoutMs, Func<bool> done)
    {
        var deadline = Environment.TickCount64 + timeoutMs;
        while (!done())
        {
            var left = deadline - Environment.TickCount64;
            if (left <= 0)
            {
                return;
            }
            PumpOnce((int)Math.Min(left, 250));
        }
    }

    public bool Roundtrip(int timeoutMs = 3000)
    {
        var finished = false;
        var callback = NewId((_, _, _) => finished = true);
        Send(1, 0, new WireWriter().UInt(callback));
        Pump(timeoutMs, () => finished);
        Forget(callback);
        return finished;
    }

    public void Dispose()
    {
        if (fd >= 0)
        {
            WaylandLibc.close(fd);
        }
        WaylandLibc.close(wakeRead);
        WaylandLibc.close(wakeWrite);
    }

    private void Dispatch(uint objectId, uint opcode, ReadOnlySpan<byte> args, Queue<int> fds)
    {
        if (objectId == 1)
        {
            if (opcode == 0)
            {
                var r = new WireReader(args);
                var target = r.UInt();
                var code = r.UInt();
                OnProtocolError?.Invoke(target, code, r.String());
            }
            else if (opcode == 1)
            {
                handlers.Remove(new WireReader(args).UInt());
            }
            return;
        }
        if (handlers.TryGetValue(objectId, out var handler))
        {
            handler(opcode, args, fds);
        }
    }

    private static void CollectFds(WaylandLibc.MsgHdr* message, Queue<int> fds)
    {
        var offset = 0;
        var control = (byte*)message->Control;
        var total = (int)message->ControlLength;
        while (offset + 16 <= total)
        {
            var length = (int)*(nuint*)(control + offset);
            if (length < 16)
            {
                break;
            }
            var level = *(int*)(control + offset + 8);
            var type = *(int*)(control + offset + 12);
            if (level == WaylandLibc.SolSocket && type == WaylandLibc.ScmRights)
            {
                for (var i = 0; i < (length - 16) / 4; i++)
                {
                    fds.Enqueue(*(int*)(control + offset + 16 + (i * 4)));
                }
            }
            offset += (length + 7) & ~7;
        }
    }

    private void SendRaw(byte[] packet, int passFd)
    {
        var control = stackalloc byte[24];
        new Span<byte>(control, 24).Clear();
        fixed (byte* data = packet)
        {
            var iov = new WaylandLibc.IoVec { Base = data, Length = (nuint)packet.Length };
            var message = new WaylandLibc.MsgHdr { Iov = &iov, IovLength = 1 };
            if (passFd >= 0)
            {
                *(nuint*)control = 20;
                *(int*)(control + 8) = WaylandLibc.SolSocket;
                *(int*)(control + 12) = WaylandLibc.ScmRights;
                *(int*)(control + 16) = passFd;
                message.Control = control;
                message.ControlLength = 24;
            }
            var sent = WaylandLibc.sendmsg(fd, &message, 0x4000);
            if (sent != packet.Length)
            {
                Closed = true;
                throw new IOException("send to compositor failed");
            }
        }
    }
}

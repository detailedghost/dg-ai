using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Text;

namespace Dg.Spikes.Wayland;

public sealed unsafe class FakeCompositor : IDisposable
{
    private readonly int serverFd;
    private readonly Thread thread;
    private readonly bool offerLayerShell;
    private readonly Dictionary<uint, string> objects = new() { [1] = "wl_display" };
    private readonly Dictionary<uint, (int Width, int Height)> layerSizes = [];
    private readonly List<int> received = [];
    private volatile bool stop;
    private byte[] pending = new byte[65536];
    private int pendingLength;
    private uint pointerId;
    private uint panelSurface;
    private bool buttonSent;

    private FakeCompositor(int serverFd, bool offerLayerShell)
    {
        this.serverFd = serverFd;
        this.offerLayerShell = offerLayerShell;
        thread = new Thread(Run) { IsBackground = true };
    }

    public ConcurrentQueue<string> Requests { get; } = new();

    public long PoolBytes { get; private set; }

    public int PoolFdCount { get; private set; }

    public static (FakeCompositor Fake, int ClientFd) Start(bool offerLayerShell = true)
    {
        var pair = stackalloc int[2];
        if (WaylandLibc.socketpair(WaylandLibc.AfUnix, WaylandLibc.SockStream | WaylandLibc.SockCloexec, 0, pair) != 0)
        {
            throw new IOException("socketpair failed");
        }
        var fake = new FakeCompositor(pair[1], offerLayerShell);
        fake.thread.Start();
        return (fake, pair[0]);
    }

    public void CloseSocket()
    {
        stop = true;
        thread.Join();
        WaylandLibc.close(serverFd);
    }

    public void Dispose()
    {
        if (!stop)
        {
            CloseSocket();
        }
    }

    private void Run()
    {
        var control = stackalloc byte[256];
        while (!stop)
        {
            var poll = new WaylandLibc.PollFd { Fd = serverFd, Events = WaylandLibc.PollIn };
            if (WaylandLibc.poll(&poll, 1, 50) <= 0)
            {
                continue;
            }
            long count;
            fixed (byte* target = pending)
            {
                var iov = new WaylandLibc.IoVec { Base = target + pendingLength, Length = (nuint)(pending.Length - pendingLength) };
                var message = new WaylandLibc.MsgHdr { Iov = &iov, IovLength = 1, Control = control, ControlLength = 256 };
                count = WaylandLibc.recvmsg(serverFd, &message, WaylandLibc.MsgDontWait | WaylandLibc.MsgCmsgCloexec);
                if (count > 0)
                {
                    var length = (int)*(nuint*)control;
                    if (message.ControlLength >= 20 && length >= 20 && *(int*)(control + 12) == WaylandLibc.ScmRights)
                    {
                        received.Add(*(int*)(control + 16));
                        PoolFdCount++;
                    }
                }
            }
            if (count <= 0)
            {
                if (count == 0)
                {
                    return;
                }
                continue;
            }
            pendingLength += (int)count;
            var offset = 0;
            while (pendingLength - offset >= 8)
            {
                var header = BitConverter.ToUInt32(pending, offset + 4);
                var size = (int)(header >> 16);
                if (size < 8 || pendingLength - offset < size)
                {
                    break;
                }
                Handle(BitConverter.ToUInt32(pending, offset), header & 0xffff, pending.AsSpan(offset + 8, size - 8));
                offset += size;
            }
            Buffer.BlockCopy(pending, offset, pending, 0, pendingLength - offset);
            pendingLength -= offset;
        }
    }

    private void Handle(uint id, uint opcode, ReadOnlySpan<byte> args)
    {
        var r = new WireReader(args);
        var kind = objects.GetValueOrDefault(id, "?");
        switch (kind, opcode)
        {
            case ("wl_display", 1):
                var registry = r.UInt();
                objects[registry] = "wl_registry";
                Global(registry, 1, "wl_compositor", 6);
                Global(registry, 2, "wl_shm", 1);
                Global(registry, 3, "wl_seat", 7);
                Global(registry, 4, "wl_output", 4);
                if (offerLayerShell)
                {
                    Global(registry, 5, "zwlr_layer_shell_v1", 4);
                }
                break;
            case ("wl_display", 0):
                var callback = r.UInt();
                Send(callback, 0, new WireWriter().UInt(0));
                break;
            case ("wl_registry", 0):
                var name = r.UInt();
                var iface = r.String();
                r.UInt();
                var newId = r.UInt();
                objects[newId] = iface;
                if (iface == "wl_seat")
                {
                    Send(newId, 0, new WireWriter().UInt(1));
                }
                break;
            case ("wl_compositor", 0):
                objects[r.UInt()] = "wl_surface";
                break;
            case ("wl_seat", 0):
                pointerId = r.UInt();
                objects[pointerId] = "wl_pointer";
                break;
            case ("zwlr_layer_shell_v1", 0):
                var layer = r.UInt();
                var surface = r.UInt();
                objects[layer] = "zwlr_layer_surface_v1";
                panelSurface = surface;
                Requests.Enqueue("get_layer_surface");
                break;
            case ("zwlr_layer_surface_v1", 0):
                var width = r.Int();
                var height = r.Int();
                layerSizes[id] = (width, height);
                Requests.Enqueue($"set_size {width} {height}");
                break;
            case ("zwlr_layer_surface_v1", 1):
                Requests.Enqueue("set_anchor");
                break;
            case ("zwlr_layer_surface_v1", 3):
                Requests.Enqueue("set_margin");
                break;
            case ("zwlr_layer_surface_v1", 6):
                Requests.Enqueue($"ack_configure {r.UInt()}");
                break;
            case ("wl_surface", 6):
                Requests.Enqueue("commit");
                var layerId = objects.First(o => o.Value == "zwlr_layer_surface_v1").Key;
                if (layerSizes.TryGetValue(layerId, out var size) && !objects.ContainsValue("configured"))
                {
                    objects[0xFFFF] = "configured";
                    Send(layerId, 0, new WireWriter().UInt(77).UInt((uint)size.Width).UInt((uint)size.Height));
                }
                break;
            case ("wl_surface", 1):
                Requests.Enqueue("attach");
                if (pointerId != 0 && !buttonSent)
                {
                    buttonSent = true;
                    Send(pointerId, 0, new WireWriter().UInt(1).UInt(id).UInt(10 * 256).UInt(10 * 256));
                    Send(pointerId, 3, new WireWriter().UInt(2).UInt(0).UInt(272).UInt(1));
                }
                break;
            case ("wl_shm", 0):
                r.UInt();
                PoolBytes = r.Int();
                Requests.Enqueue($"create_pool {PoolBytes}");
                break;
        }
    }

    private void Global(uint registry, uint name, string iface, uint version) =>
        Send(registry, 0, new WireWriter().UInt(name).String(iface).UInt(version));

    private void Send(uint id, ushort opcode, WireWriter args)
    {
        var body = args.Span;
        var packet = new byte[8 + body.Length];
        BitConverter.TryWriteBytes(packet.AsSpan(0, 4), id);
        BitConverter.TryWriteBytes(packet.AsSpan(4, 4), (uint)((packet.Length << 16) | opcode));
        body.CopyTo(packet.AsSpan(8));
        fixed (byte* data = packet)
        {
            var iov = new WaylandLibc.IoVec { Base = data, Length = (nuint)packet.Length };
            var message = new WaylandLibc.MsgHdr { Iov = &iov, IovLength = 1 };
            WaylandLibc.sendmsg(serverFd, &message, 0x4000);
        }
    }
}

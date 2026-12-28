using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Dg.Spikes.Wayland;

public enum KeyboardMode : uint
{
    None = 0,
    Exclusive = 1,
    OnDemand = 2,
}

public enum CloseMethod
{
    None,
    Focus,
    Backdrop,
}

public sealed record PanelOptions
{
    public int Width { get; init; } = 340;

    public int Height { get; init; } = 300;

    public uint Anchor { get; init; } = Anchors.Top | Anchors.Right;

    public int MarginTop { get; init; }

    public int MarginLeft { get; init; }

    public int MarginRight { get; init; }

    public KeyboardMode Keyboard { get; init; } = KeyboardMode.OnDemand;

    public string Layer { get; init; } = "top";

    public string? OutputName { get; init; }

    public int? ScaleOverride { get; init; }

    public CloseMethod Close { get; init; } = CloseMethod.Backdrop;
}

public static class Anchors
{
    public const uint Top = 1;
    public const uint Bottom = 2;
    public const uint Left = 4;
    public const uint Right = 8;
}

public sealed record OutputInfo(uint Id, uint Name)
{
    public string? Label { get; set; }

    public int Scale { get; set; } = 1;

    public int X { get; set; }

    public int Y { get; set; }

    public int Width { get; set; }

    public int Height { get; set; }
}

public sealed unsafe class WaylandClient : IDisposable
{
    private const uint ArgbFormat = 0;
    private readonly WaylandConnection conn;
    private readonly Action<string> log;
    private readonly List<OutputInfo> outputs = [];
    private readonly List<Surface> surfaces = [];
    private uint compositor,
        shm,
        seat,
        layerShell;
    private uint pointer,
        keyboard;
    private uint pointerSurface,
        keyboardSurface;
    private double pointerX,
        pointerY;
    private Surface? panel;
    private Surface? backdrop;
    private PanelOptions options = new();
    private int shownScale = 1;
    private bool frameWaiting,
        dirty;
    private long openedAt;

    public WaylandClient(WaylandConnection conn, Action<string> log)
    {
        this.conn = conn;
        this.log = log;
        conn.OnProtocolError = (target, code, message) => log($"protocol error object {target} code {code}: {message}");
    }

    public IReadOnlyList<OutputInfo> Outputs => outputs;

    public double LastShowMs { get; private set; } = -1;

    public bool PanelOpen => panel is not null;

    public string? Init()
    {
        uint registry = 0;
        registry = conn.NewId(
            (opcode, args, _) =>
            {
                if (opcode != 0)
                {
                    return;
                }
                var r = new WireReader(args);
                var name = r.UInt();
                var iface = r.String();
                var version = r.UInt();
                Bind(registry, name, iface, version);
            }
        );
        conn.Send(1, 1, new WireWriter().UInt(registry));
        if (!conn.Roundtrip() || !conn.Roundtrip())
        {
            return "no answer from the compositor";
        }
        if (layerShell == 0)
        {
            return "no layer shell";
        }
        if (compositor == 0 || shm == 0)
        {
            return "no compositor or shm global";
        }
        return null;
    }

    public void Pump(int timeoutMs) => conn.PumpOnce(timeoutMs);

    public void Pump(int timeoutMs, Func<bool> done) => conn.Pump(timeoutMs, done);

    public bool Roundtrip() => conn.Roundtrip();

    public void Open(PanelOptions panelOptions)
    {
        openedAt = Stopwatch.GetTimestamp();
        options = panelOptions;
        var output = options.OutputName is null ? null : outputs.FirstOrDefault(o => o.Label == options.OutputName);
        if (options.Close == CloseMethod.Backdrop)
        {
            backdrop = CreateSurface("dg-spike-backdrop", output, 0, 0, Anchors.Top | Anchors.Bottom | Anchors.Left | Anchors.Right, KeyboardMode.None, -1, isPanel: false);
        }
        panel = CreateSurface("dg-spike-panel", output, options.Width, options.Height, options.Anchor, options.Keyboard, 0, isPanel: true);
        shownScale = options.ScaleOverride ?? output?.Scale ?? outputs.FirstOrDefault()?.Scale ?? 1;
    }

    public void Close()
    {
        foreach (var surface in surfaces.ToArray())
        {
            Destroy(surface);
        }
        surfaces.Clear();
        panel = null;
        backdrop = null;
        conn.Roundtrip(1000);
    }

    public void Dispose()
    {
        conn.Dispose();
    }

    private void Bind(uint registry, uint name, string iface, uint version)
    {
        uint Make(uint max, WlEventHandler? handler = null)
        {
            var id = conn.NewId(handler);
            conn.Send(registry, 0, new WireWriter().UInt(name).String(iface).UInt(Math.Min(version, max)).UInt(id));
            return id;
        }

        switch (iface)
        {
            case "wl_compositor":
                compositor = Make(6);
                break;
            case "wl_shm":
                shm = Make(1);
                break;
            case "zwlr_layer_shell_v1":
                layerShell = Make(4);
                break;
            case "wl_seat":
                seat = Make(7, SeatEvent);
                break;
            case "wl_output":
                var info = new OutputInfo(0, name);
                outputs.Add(info);
                outputObjects[info] = Make(4, (opcode, args, _) => OutputEvent(info, opcode, args));
                break;
        }
    }

    private void OutputEvent(OutputInfo info, uint opcode, ReadOnlySpan<byte> args)
    {
        var r = new WireReader(args);
        switch (opcode)
        {
            case 0:
                info.X = r.Int();
                info.Y = r.Int();
                break;
            case 1:
                r.UInt();
                info.Width = r.Int();
                info.Height = r.Int();
                break;
            case 3:
                info.Scale = r.Int();
                log($"output {info.Label ?? info.Name.ToString()} scale {info.Scale}");
                break;
            case 4:
                info.Label = r.String();
                break;
        }
    }

    private void SeatEvent(uint opcode, ReadOnlySpan<byte> args, Queue<int> fds)
    {
        if (opcode != 0)
        {
            return;
        }
        var caps = new WireReader(args).UInt();
        if ((caps & 1) != 0 && pointer == 0)
        {
            pointer = conn.NewId(PointerEvent);
            conn.Send(seat, 0, new WireWriter().UInt(pointer));
        }
        if ((caps & 2) != 0 && keyboard == 0)
        {
            keyboard = conn.NewId(KeyboardEvent);
            conn.Send(seat, 1, new WireWriter().UInt(keyboard));
        }
    }

    private void PointerEvent(uint opcode, ReadOnlySpan<byte> args, Queue<int> fds)
    {
        var r = new WireReader(args);
        switch (opcode)
        {
            case 0:
                r.UInt();
                pointerSurface = r.UInt();
                pointerX = r.Fixed();
                pointerY = r.Fixed();
                log($"pointer enter {Label(pointerSurface)} {pointerX:0.#} {pointerY:0.#}");
                break;
            case 1:
                r.UInt();
                log($"pointer leave {Label(r.UInt())}");
                pointerSurface = 0;
                break;
            case 2:
                r.UInt();
                pointerX = r.Fixed();
                pointerY = r.Fixed();
                log($"pointer motion {pointerX:0.#} {pointerY:0.#}");
                if (pointerSurface == panel?.SurfaceId)
                {
                    dirty = true;
                    Redraw(panel);
                }
                break;
            case 3:
                r.UInt();
                r.UInt();
                var button = r.UInt();
                var state = r.UInt();
                log($"pointer button {button} {(state == 1 ? "press" : "release")} on {Label(pointerSurface)}");
                if (state == 1 && backdrop is not null && pointerSurface == backdrop.SurfaceId)
                {
                    log("close by backdrop press");
                    Close();
                }
                break;
        }
    }

    private void KeyboardEvent(uint opcode, ReadOnlySpan<byte> args, Queue<int> fds)
    {
        var r = new WireReader(args);
        switch (opcode)
        {
            case 1:
                r.UInt();
                keyboardSurface = r.UInt();
                log($"keyboard enter {Label(keyboardSurface)}");
                break;
            case 2:
                r.UInt();
                log($"keyboard leave {Label(r.UInt())}");
                keyboardSurface = 0;
                if (options.Close == CloseMethod.Focus && panel is not null)
                {
                    log("close by focus loss");
                    Close();
                }
                break;
            case 3:
                r.UInt();
                r.UInt();
                var key = r.UInt();
                var state = r.UInt();
                log($"key {key} {(state == 1 ? "press" : "release")}");
                if (key == 1 && state == 1 && panel is not null)
                {
                    log("close by escape");
                    Close();
                }
                break;
        }
    }

    private string Label(uint surfaceId) =>
        surfaceId == panel?.SurfaceId ? "panel"
        : surfaceId == backdrop?.SurfaceId ? "backdrop"
        : "other";

    private Surface CreateSurface(string name, OutputInfo? output, int width, int height, uint anchor, KeyboardMode keyboardMode, int zone, bool isPanel)
    {
        var surface = new Surface { IsPanel = isPanel, Width = width, Height = height };
        surface.SurfaceId = conn.NewId(
            (opcode, args, _) =>
            {
                if (opcode == 2)
                {
                    var preferred = new WireReader(args).Int();
                    if (isPanel && options.ScaleOverride is null && preferred != shownScale)
                    {
                        log($"preferred buffer scale {preferred}");
                        shownScale = preferred;
                        if (surface.Configured)
                        {
                            Redraw(surface, force: true);
                        }
                    }
                }
            }
        );
        conn.Send(compositor, 0, new WireWriter().UInt(surface.SurfaceId));
        surface.LayerId = conn.NewId(
            (opcode, args, _) =>
            {
                var r = new WireReader(args);
                if (opcode == 0)
                {
                    var serial = r.UInt();
                    var w = r.Int();
                    var h = r.Int();
                    if (w > 0)
                    {
                        surface.Width = w;
                    }
                    if (h > 0)
                    {
                        surface.Height = h;
                    }
                    conn.Send(surface.LayerId, 6, new WireWriter().UInt(serial));
                    surface.Configured = true;
                    Redraw(surface, force: true);
                    if (isPanel)
                    {
                        LastShowMs = Stopwatch.GetElapsedTime(openedAt).TotalMilliseconds;
                        log($"show ms {LastShowMs:0.0}");
                    }
                }
                else if (opcode == 1)
                {
                    log("layer surface closed by compositor");
                }
            }
        );
        var layer = options.Layer == "overlay" ? 3u : 2u;
        conn.Send(layerShell, 0, new WireWriter().UInt(surface.LayerId).UInt(surface.SurfaceId).UInt(output is null ? 0 : OutputObject(output)).UInt(layer).String(name));
        conn.Send(surface.LayerId, 0, new WireWriter().UInt((uint)width).UInt((uint)height));
        conn.Send(surface.LayerId, 1, new WireWriter().UInt(anchor));
        conn.Send(surface.LayerId, 2, new WireWriter().Int(zone));
        conn.Send(surface.LayerId, 3, new WireWriter().Int(options.MarginTop).Int(options.MarginRight).Int(0).Int(options.MarginLeft));
        conn.Send(surface.LayerId, 4, new WireWriter().UInt((uint)keyboardMode));
        conn.Send(surface.SurfaceId, 6);
        surfaces.Add(surface);
        return surface;
    }

    private readonly Dictionary<OutputInfo, uint> outputObjects = [];

    private uint OutputObject(OutputInfo info) => outputObjects.TryGetValue(info, out var id) ? id : 0;

    private void Redraw(Surface surface, bool force = false)
    {
        if (!surface.Configured || surface.Width <= 0 || surface.Height <= 0)
        {
            return;
        }
        if (frameWaiting && !force)
        {
            dirty = true;
            return;
        }
        var scale = surface.IsPanel ? shownScale : 1;
        var pixelW = surface.Width * scale;
        var pixelH = surface.Height * scale;
        surface.Buffer?.Dispose(conn);
        surface.Buffer = ShmBuffer.Create(conn, shm, pixelW, pixelH);
        if (surface.IsPanel)
        {
            Draw(surface.Buffer, scale, pointerSurface == surface.SurfaceId ? (pointerX, pointerY) : null);
        }
        conn.Send(surface.SurfaceId, 8, new WireWriter().Int(scale));
        conn.Send(surface.SurfaceId, 1, new WireWriter().UInt(surface.Buffer.Id).Int(0).Int(0));
        conn.Send(surface.SurfaceId, 9, new WireWriter().Int(0).Int(0).Int(pixelW).Int(pixelH));
        var callback = conn.NewId(
            (opcode, _, _) =>
            {
                frameWaiting = false;
                if (dirty && surface.IsPanel && panel == surface)
                {
                    dirty = false;
                    Redraw(surface);
                }
            }
        );
        frameWaiting = true;
        conn.Send(surface.SurfaceId, 3, new WireWriter().UInt(callback));
        conn.Send(surface.SurfaceId, 6);
        dirty = false;
    }

    private void Draw(ShmBuffer buffer, int scale, (double X, double Y)? hover)
    {
        var pixels = new Span<uint>(buffer.Pointer, buffer.Width * buffer.Height);
        const uint fill = 0xFF1B1B1F;
        const uint border = 0xFFE8E8E8;
        var b = 2 * scale;
        for (var y = 0; y < buffer.Height; y++)
        {
            for (var x = 0; x < buffer.Width; x++)
            {
                var edge = x < b || y < b || x >= buffer.Width - b || y >= buffer.Height - b;
                pixels[(y * buffer.Width) + x] = edge ? border : fill;
            }
        }
        if (hover is { } point)
        {
            var cx = (int)(point.X * scale);
            var cy = (int)(point.Y * scale);
            for (var y = Math.Max(b, cy - (20 * scale)); y < Math.Min(buffer.Height - b, cy + (20 * scale)); y++)
            {
                for (var x = Math.Max(b, cx - (20 * scale)); x < Math.Min(buffer.Width - b, cx + (20 * scale)); x++)
                {
                    pixels[(y * buffer.Width) + x] = 0xFF4060C0;
                }
            }
        }
        var mid = buffer.Height / 2;
        var run = 0;
        while (run < buffer.Width && pixels[(mid * buffer.Width) + run] == border)
        {
            run++;
        }
        log($"border device px {run} at scale {scale}");
    }

    private void Destroy(Surface surface)
    {
        conn.Send(surface.LayerId, 7);
        conn.Send(surface.SurfaceId, 0);
        surface.Buffer?.Dispose(conn);
    }

    private sealed class Surface
    {
        public bool IsPanel { get; init; }

        public uint SurfaceId { get; set; }

        public uint LayerId { get; set; }

        public int Width { get; set; }

        public int Height { get; set; }

        public bool Configured { get; set; }

        public ShmBuffer? Buffer { get; set; }
    }
}

public sealed unsafe class ShmBuffer
{
    private nuint length;

    public uint Id { get; private set; }

    public uint* Pointer { get; private set; }

    public int Width { get; private set; }

    public int Height { get; private set; }

    public long PoolBytes => (long)length;

    public static ShmBuffer Create(WaylandConnection conn, uint shm, int width, int height)
    {
        var size = (nuint)(width * height * 4);
        var fd = WaylandLibc.memfd_create("dg-spike", 1);
        if (fd < 0 || WaylandLibc.ftruncate(fd, (long)size) != 0)
        {
            throw new IOException("memfd failed");
        }
        var map = WaylandLibc.mmap(null, size, 3, 1, fd, 0);
        if (map == (void*)-1)
        {
            throw new IOException("mmap failed");
        }
        var pool = conn.NewId();
        conn.Send(shm, 0, new WireWriter().UInt(pool).Int((int)size), fd);
        WaylandLibc.close(fd);
        var buffer = conn.NewId();
        conn.Send(pool, 0, new WireWriter().UInt(buffer).Int(0).Int(width).Int(height).Int(width * 4).UInt(ArgbFormat));
        conn.Send(pool, 1);
        conn.SetHandler(buffer, (_, _, _) => { });
        return new ShmBuffer
        {
            Id = buffer,
            Pointer = (uint*)map,
            Width = width,
            Height = height,
            length = size,
        };
    }

    public void Dispose(WaylandConnection conn)
    {
        if (Pointer is null)
        {
            return;
        }
        conn.Send(Id, 0);
        WaylandLibc.munmap(Pointer, length);
        Pointer = null;
    }

    private const uint ArgbFormat = 0;
}

using System.Collections.Concurrent;
using System.Diagnostics;
using Dg.Spikes.Tray;
using Dg.Spikes.Wayland;

var mode = args.Length > 0 ? args[0] : "help";
var opts = Options.Parse(args.Skip(1).ToArray());
var logPath = opts.Text("log", "");
var logLock = new object();
var clock = Stopwatch.StartNew();

void Log(string line)
{
    var text = $"{clock.ElapsedMilliseconds,7} {line}";
    lock (logLock)
    {
        Console.Error.WriteLine(text);
        if (logPath.Length > 0)
        {
            File.AppendAllText(logPath, text + "\n");
        }
    }
}

using var stop = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) =>
{
    e.Cancel = true;
    stop.Cancel();
};
System.Runtime.InteropServices.PosixSignalRegistration.Create(System.Runtime.InteropServices.PosixSignal.SIGTERM, _ => stop.Cancel());
var seconds = opts.Int("seconds", 60);
stop.CancelAfter(TimeSpan.FromSeconds(seconds));
var item = new SniItem { Log = Log };
var activations = new ConcurrentQueue<(int X, int Y, long At)>();

switch (mode)
{
    case "icon":
    {
        var size = opts.Int("size", 64);
        var rate = opts.Int("rate", 0);
        var frames = Enumerable.Range(0, 8).Select(i => Frames.Ghost(size, i)).ToArray();
        item.Icon = frames[0];
        await using var host = await StartHostAsync();
        Log($"ready pid {Environment.ProcessId} size {size} rate {rate}");
        if (rate > 0)
        {
            using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1.0 / rate));
            var i = 0;
            try
            {
                while (await timer.WaitForNextTickAsync(stop.Token))
                {
                    item.Icon = frames[++i % frames.Length];
                    await host.NewIconAsync(stop.Token);
                }
            }
            catch (OperationCanceledException) { }
        }
        else
        {
            await WaitAsync();
        }
        return 0;
    }
    case "alpha":
    {
        item.Icon = Frames.RedSquare(opts.Text("kind", "straight") == "premultiplied");
        await using var host = await StartHostAsync();
        Log($"ready pid {Environment.ProcessId} alpha {opts.Text("kind", "straight")}");
        await WaitAsync();
        return 0;
    }
    case "itemismenu":
    {
        item.Icon = Frames.Ghost(64, 0);
        await using var host = await StartHostAsync();
        Log($"ready pid {Environment.ProcessId} ItemIsMenu false");
        try
        {
            await Task.Delay(TimeSpan.FromSeconds(opts.Int("flip-after", 5)), stop.Token);
            item.ItemIsMenu = true;
            await host.PropertiesChangedAsync(stop.Token);
            Log("ItemIsMenu true (no re-register)");
            await WaitAsync();
        }
        catch (OperationCanceledException) { }
        return 0;
    }
    case "panel" or "show-time":
        return await PanelAsync(mode == "show-time");
    default:
        Console.Error.WriteLine("usage: tray-desktop icon|alpha|itemismenu|panel|show-time [--key value]");
        return 2;
}

async Task WaitAsync()
{
    try
    {
        await Task.Delay(Timeout.Infinite, stop.Token);
    }
    catch (OperationCanceledException) { }
}

async Task<ISniHost> StartHostAsync()
{
    var host = TrayStubCommand.CreateHost() ?? throw new InvalidOperationException("this build has no D-Bus client");
    await host.StartAsync(item, stop.Token);
    return host;
}

async Task<int> PanelAsync(bool timing)
{
    item.Icon = Frames.Ghost(64, 0);
    var connection = WaylandConnection.Connect();
    using var client = new WaylandClient(connection, Log);
    if (client.Init() is { } problem)
    {
        Log($"error {problem}");
        return 4;
    }
    var panelOptions = new PanelOptions
    {
        Anchor = opts.Text("anchor", "corner") == "left" ? Anchors.Top | Anchors.Left : Anchors.Top | Anchors.Right,
        MarginLeft = opts.Int("margin-left", 0),
        Keyboard = opts.Text("keyboard", "on_demand") switch
        {
            "exclusive" => KeyboardMode.Exclusive,
            "none" => KeyboardMode.None,
            _ => KeyboardMode.OnDemand,
        },
        Layer = opts.Text("layer", "top"),
        OutputName = opts.Text("output", "") is { Length: > 0 } name ? name : null,
        ScaleOverride = opts.Int("scale", 0) is > 0 and var scale ? scale : null,
        Close = opts.Text("close", "backdrop") switch
        {
            "focus" => CloseMethod.Focus,
            "none" => CloseMethod.None,
            _ => CloseMethod.Backdrop,
        },
    };
    item.Activated = (x, y) =>
    {
        activations.Enqueue((x, y, Stopwatch.GetTimestamp()));
        connection.Wake();
    };
    await using var host = await StartHostAsync();
    Log($"ready pid {Environment.ProcessId} bus {host.BusName} outputs {string.Join(',', client.Outputs.Select(o => $"{o.Label}:{o.Scale}:{o.Width}x{o.Height}@{o.X},{o.Y}"))}");
    if (opts.Bool("open-now"))
    {
        client.Open(panelOptions);
    }
    var autoClose = opts.Int("auto-close-ms", 0);
    var openedAt = 0L;
    var shows = 0;
    while (!stop.IsCancellationRequested)
    {
        client.Pump(1000);
        while (activations.TryDequeue(out var a))
        {
            Log($"activate {a.X} {a.Y}");
            if (client.PanelOpen)
            {
                Log("second activate closes the panel");
                client.Close();
                continue;
            }
            client.Open(panelOptions);
            openedAt = Environment.TickCount64;
            shows++;
            client.Pump(2000, () => client.LastShowMs >= 0);
            if (timing)
            {
                Log($"SHOW {shows} {Stopwatch.GetElapsedTime(a.At).TotalMilliseconds:0.0}");
            }
        }
        if (autoClose > 0 && client.PanelOpen && Environment.TickCount64 - openedAt > autoClose)
        {
            client.Close();
        }
    }
    return 0;
}

internal sealed record Options(Dictionary<string, string> Values)
{
    public static Options Parse(string[] args)
    {
        var map = new Dictionary<string, string>();
        for (var i = 0; i < args.Length; i++)
        {
            if (!args[i].StartsWith("--", StringComparison.Ordinal))
            {
                continue;
            }
            var key = args[i][2..];
            map[key] = i + 1 < args.Length && !args[i + 1].StartsWith("--", StringComparison.Ordinal) ? args[++i] : "true";
        }
        return new Options(map);
    }

    public string Text(string key, string fallback) => Values.GetValueOrDefault(key, fallback);

    public int Int(string key, int fallback) => int.TryParse(Values.GetValueOrDefault(key), out var v) ? v : fallback;

    public bool Bool(string key) => Values.ContainsKey(key);
}

internal static class Frames
{
    public static SniPixmap Ghost(int size, int frame)
    {
        var data = new byte[size * size * 4];
        var cx = (size / 2.0) + ((frame % 4) - 1.5) * (size / 40.0);
        var cy = size / 2.0;
        var r = size * 0.38;
        for (var y = 0; y < size; y++)
        {
            for (var x = 0; x < size; x++)
            {
                var inside = ((x - cx) * (x - cx)) + ((y - cy) * (y - cy)) <= r * r || (x > cx - r && x < cx + r && y > cy && y < cy + r + (frame % 3));
                var o = ((y * size) + x) * 4;
                if (inside)
                {
                    data[o] = 255;
                    data[o + 1] = 235;
                    data[o + 2] = 235;
                    data[o + 3] = 245;
                }
            }
        }
        return new SniPixmap(size, size, data);
    }

    public static SniPixmap RedSquare(bool premultiplied)
    {
        const int size = 48;
        var data = new byte[size * size * 4];
        for (var i = 0; i < size * size; i++)
        {
            data[(i * 4)] = 128;
            data[(i * 4) + 1] = (byte)(premultiplied ? 128 : 255);
        }
        return new SniPixmap(size, size, data);
    }
}

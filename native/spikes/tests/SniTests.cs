using Dg.Spikes.OwnDBus;
using Dg.Spikes.Tray;

namespace Dg.Spikes.Tests;

public sealed class SniTests
{
    [Fact]
    public async Task Start_OnPrivateBus_RegistersTheItemWithTheWatcherOnce()
    {
        using var bus = new PrivateBus();
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        var registrations = new List<string>();
        await using var watcher = await DBusConnection.ConnectAsync(bus.Address, cts.Token);
        watcher.OnCall = call =>
        {
            if (call.Member == "RegisterStatusNotifierItem")
            {
                var r = call.BodyReader();
                lock (registrations)
                {
                    registrations.Add(r.String());
                }
                return ValueTask.FromResult<Message?>(call.ReplyTo("", []));
            }
            return ValueTask.FromResult<Message?>(null);
        };
        Assert.True(await watcher.RequestNameAsync(SniItem.WatcherName, cts.Token));

        await using var host = TrayStubCommand.CreateHost(bus.Address)!;
        await host.StartAsync(new SniItem(), cts.Token);

        lock (registrations)
        {
            Assert.Single(registrations);
            Assert.Equal(host.BusName, registrations[0]);
        }
    }

    [Fact]
    public async Task GetAll_AfterRegistering_ReturnsTheIconPixmapAndMenuPath()
    {
        using var bus = new PrivateBus();
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        await using var watcher = await DBusConnection.ConnectAsync(bus.Address, cts.Token);
        watcher.OnCall = call => ValueTask.FromResult<Message?>(call.ReplyTo("", []));
        await watcher.RequestNameAsync(SniItem.WatcherName, cts.Token);
        await using var host = TrayStubCommand.CreateHost(bus.Address)!;
        var item = new SniItem { Icon = new SniPixmap(2, 2, new byte[16]) };
        await host.StartAsync(item, cts.Token);

        var w = new DBusWriter();
        w.String("org.kde.StatusNotifierItem");
        var reply = await watcher.CallAsync(host.BusName, SniItem.ItemPath, "org.freedesktop.DBus.Properties", "GetAll", "s", w.Span.ToArray(), cts.Token);

        Assert.Equal("a{sv}", reply.Signature);
        var text = System.Text.Encoding.UTF8.GetString(reply.Body);
        Assert.Contains("IconPixmap", text);
        Assert.Contains(SniItem.MenuPath, text);
    }

    [Fact]
    public async Task MenuCalls_AfterRegistering_AnswerLayoutAboutToShowAndEvent()
    {
        using var bus = new PrivateBus();
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        await using var watcher = await DBusConnection.ConnectAsync(bus.Address, cts.Token);
        watcher.OnCall = call => ValueTask.FromResult<Message?>(call.ReplyTo("", []));
        await watcher.RequestNameAsync(SniItem.WatcherName, cts.Token);
        await using var host = TrayStubCommand.CreateHost(bus.Address)!;
        await host.StartAsync(new SniItem(), cts.Token);

        var layoutArgs = new DBusWriter();
        layoutArgs.Int32(0);
        layoutArgs.Int32(-1);
        var names = layoutArgs.BeginArray(4);
        layoutArgs.EndArray(names);
        var layout = await watcher.CallAsync(host.BusName, SniItem.MenuPath, "com.canonical.dbusmenu", "GetLayout", "iias", layoutArgs.Span.ToArray(), cts.Token);
        var show = new DBusWriter();
        show.Int32(0);
        var about = await watcher.CallAsync(host.BusName, SniItem.MenuPath, "com.canonical.dbusmenu", "AboutToShow", "i", show.Span.ToArray(), cts.Token);
        var ev = new DBusWriter();
        ev.Int32(1);
        ev.String("clicked");
        ev.Signature("s");
        ev.String("");
        ev.UInt32(0);
        var eventReply = await watcher.CallAsync(host.BusName, SniItem.MenuPath, "com.canonical.dbusmenu", "Event", "isvu", ev.Span.ToArray(), cts.Token);

        Assert.Equal("u(ia{sv}av)", layout.Signature);
        var body = System.Text.Encoding.UTF8.GetString(layout.Body);
        foreach (var label in SniItem.MenuLabels)
        {
            Assert.Contains(label, body);
        }
        Assert.Equal("b", about.Signature);
        Assert.Equal(MessageKind.Return, eventReply.Kind);
    }
}

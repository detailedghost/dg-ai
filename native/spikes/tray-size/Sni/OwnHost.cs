using Dg.Spikes.OwnDBus;

namespace Dg.Spikes.Tray;

public sealed class OwnHost(string? busAddress = null) : ISniHost
{
    private const string PropsIface = "org.freedesktop.DBus.Properties";
    private const string ItemIface = "org.kde.StatusNotifierItem";
    private const string MenuIface = "com.canonical.dbusmenu";

    private DBusConnection? bus;
    private SniItem item = new();

    public string BusName { get; private set; } = "";

    public async Task StartAsync(SniItem sni, CancellationToken ct)
    {
        item = sni;
        bus = await DBusConnection.ConnectAsync(busAddress, ct);
        bus.OnCall = HandleAsync;
        BusName = $"org.kde.StatusNotifierItem-{Environment.ProcessId}-1";
        if (!await bus.RequestNameAsync(BusName, ct))
        {
            throw new InvalidOperationException("could not own the item name");
        }
        var w = new DBusWriter();
        w.String(BusName);
        await bus.CallAsync(SniItem.WatcherName, SniItem.WatcherPath, SniItem.WatcherName, "RegisterStatusNotifierItem", "s", w.Span.ToArray(), ct);
    }

    public Task NewIconAsync(CancellationToken ct) => bus!.SignalAsync(SniItem.ItemPath, ItemIface, "NewIcon", "", [], ct);

    public Task PropertiesChangedAsync(CancellationToken ct)
    {
        var w = new DBusWriter();
        w.String(ItemIface);
        var changed = w.BeginArray(8);
        w.Align(8);
        w.String("ItemIsMenu");
        w.VariantBool(item.ItemIsMenu);
        w.EndArray(changed);
        var invalidated = w.BeginArray(4);
        w.EndArray(invalidated);
        return bus!.SignalAsync(SniItem.ItemPath, PropsIface, "PropertiesChanged", "sa{sv}as", w.Span.ToArray(), ct);
    }

    public async ValueTask DisposeAsync()
    {
        if (bus is not null)
        {
            await bus.DisposeAsync();
        }
    }

    private ValueTask<Message?> HandleAsync(Message call)
    {
        var reply = call.Interface switch
        {
            PropsIface => Properties(call),
            ItemIface => Item(call),
            MenuIface => Menu(call),
            "org.freedesktop.DBus.Introspectable" => null,
            _ => null,
        };
        return ValueTask.FromResult(reply);
    }

    private Message? Item(Message call)
    {
        var r = call.BodyReader();
        switch (call.Member)
        {
            case "Activate" or "SecondaryActivate" or "ContextMenu":
                var x = r.Int32();
                var y = r.Int32();
                item.Log?.Invoke($"{call.Member} {x} {y}");
                if (call.Member == "Activate")
                {
                    item.Activated?.Invoke(x, y);
                }
                return call.ReplyTo("", []);
            case "Scroll":
                return call.ReplyTo("", []);
            default:
                return null;
        }
    }

    private Message? Properties(Message call)
    {
        var r = call.BodyReader();
        var iface = r.String();
        var isMenu = iface == MenuIface;
        if (iface != ItemIface && !isMenu)
        {
            return null;
        }
        var w = new DBusWriter();
        switch (call.Member)
        {
            case "Get":
                var name = r.String();
                return isMenu ? null : WriteGet(call, w, name);
            case "GetAll":
                var entries = w.BeginArray(8);
                if (isMenu)
                {
                    MenuProperty(w, "Version", "u", x => x.UInt32(3));
                    MenuProperty(w, "TextDirection", "s", x => x.String("ltr"));
                    MenuProperty(w, "Status", "s", x => x.String("normal"));
                }
                else
                {
                    foreach (var key in PropertyNames)
                    {
                        w.Align(8);
                        w.String(key);
                        WriteVariant(w, key);
                    }
                }
                w.EndArray(entries);
                return call.ReplyTo("a{sv}", w.Span.ToArray());
            default:
                return null;
        }
    }

    private static void MenuProperty(DBusWriter w, string name, string sig, Action<DBusWriter> value)
    {
        w.Align(8);
        w.String(name);
        w.Signature(sig);
        value(w);
    }

    private Message WriteGet(Message call, DBusWriter w, string name)
    {
        WriteVariant(w, name);
        return call.ReplyTo("v", w.Span.ToArray());
    }

    private static readonly string[] PropertyNames =
    [
        "Category", "Id", "Title", "Status", "WindowId", "IconName", "IconPixmap", "OverlayIconName", "OverlayIconPixmap",
        "AttentionIconName", "AttentionIconPixmap", "AttentionMovieName", "ToolTip", "ItemIsMenu", "Menu",
    ];

    private void WriteVariant(DBusWriter w, string name)
    {
        switch (name)
        {
            case "Category":
                w.VariantString("ApplicationStatus");
                break;
            case "Id":
                w.VariantString(item.Id);
                break;
            case "Title":
                w.VariantString(item.Title);
                break;
            case "Status":
                w.VariantString("Active");
                break;
            case "WindowId":
                w.VariantUInt32(0);
                break;
            case "IconName" or "OverlayIconName" or "AttentionIconName" or "AttentionMovieName":
                w.VariantString("");
                break;
            case "IconPixmap":
                w.Signature("a(iiay)");
                Pixmaps(w, item.Icon);
                break;
            case "OverlayIconPixmap" or "AttentionIconPixmap":
                w.Signature("a(iiay)");
                Pixmaps(w, null);
                break;
            case "ToolTip":
                w.Signature("(sa(iiay)ss)");
                w.Align(8);
                w.String("");
                Pixmaps(w, null);
                w.String(item.Title);
                w.String("");
                break;
            case "ItemIsMenu":
                w.VariantBool(item.ItemIsMenu);
                break;
            case "Menu":
                w.VariantPath(SniItem.MenuPath);
                break;
            default:
                throw new InvalidOperationException(name);
        }
    }

    private static void Pixmaps(DBusWriter w, SniPixmap? pixmap)
    {
        var array = w.BeginArray(8);
        if (pixmap is not null)
        {
            w.Align(8);
            w.Int32(pixmap.Width);
            w.Int32(pixmap.Height);
            var bytes = w.BeginArray(1);
            w.Bytes(pixmap.Argb);
            w.EndArray(bytes);
        }
        w.EndArray(array);
    }

    private Message? Menu(Message call)
    {
        var r = call.BodyReader();
        var w = new DBusWriter();
        switch (call.Member)
        {
            case "GetLayout":
                w.UInt32(1);
                Node(w, 0, "submenu", null);
                return call.ReplyTo("u(ia{sv}av)", w.Span.ToArray());
            case "AboutToShow":
                item.Log?.Invoke("AboutToShow");
                w.Bool(false);
                return call.ReplyTo("b", w.Span.ToArray());
            case "Event":
                var id = r.Int32();
                var kind = r.String();
                item.Log?.Invoke($"Event {id} {kind}");
                return call.ReplyTo("", []);
            default:
                return null;
        }
    }

    private static void Node(DBusWriter w, int id, string childrenDisplay, string? label)
    {
        w.Align(8);
        w.Int32(id);
        var props = w.BeginArray(8);
        if (label is not null)
        {
            w.Align(8);
            w.String("label");
            w.VariantString(label);
        }
        else
        {
            w.Align(8);
            w.String("children-display");
            w.VariantString(childrenDisplay);
        }
        w.EndArray(props);
        var children = w.BeginArray(1);
        if (label is null)
        {
            for (var i = 0; i < SniItem.MenuLabels.Length; i++)
            {
                w.Signature("(ia{sv}av)");
                Node(w, i + 1, "", SniItem.MenuLabels[i]);
            }
        }
        w.EndArray(children);
    }
}

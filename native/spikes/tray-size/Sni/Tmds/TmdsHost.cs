using Tmds.DBus.Protocol;

namespace Dg.Spikes.Tray;

public sealed class TmdsHost(string? busAddress = null) : ISniHost
{
    private const string PropsIface = "org.freedesktop.DBus.Properties";
    private const string ItemIface = "org.kde.StatusNotifierItem";
    private const string MenuIface = "com.canonical.dbusmenu";

    private DBusConnection? bus;

    public string BusName { get; private set; } = "";

    public async Task StartAsync(SniItem item, CancellationToken ct)
    {
        bus = new DBusConnection(
            new DBusConnectionOptions(busAddress ?? DBusAddress.Session ?? throw new InvalidOperationException("no session bus"))
            {
                OnException = context => Console.Error.WriteLine($"tmds {context.Source}: {context.Exception}"),
            }
        );
        await bus.ConnectAsync();
        bus.AddMethodHandler(new ItemHandler(item));
        bus.AddMethodHandler(new MenuHandler(item));
        BusName = $"org.kde.StatusNotifierItem-{Environment.ProcessId}-1";
        await bus.RequestNameAsync(BusName, RequestNameOptions.Default);
        await bus.CallMethodAsync(RegisterMessage(bus, BusName));
    }

    private static MessageBuffer RegisterMessage(DBusConnection connection, string name)
    {
        using var w = connection.GetMessageWriter();
        w.WriteMethodCallHeader(SniItem.WatcherName, SniItem.WatcherPath, SniItem.WatcherName, "RegisterStatusNotifierItem", "s");
        w.WriteString(name);
        return w.CreateMessage();
    }

    public Task NewIconAsync(CancellationToken ct)
    {
        using var w = bus!.GetMessageWriter();
        w.WriteSignalHeader(null, SniItem.ItemPath, ItemIface, "NewIcon");
        bus.TrySendMessage(w.CreateMessage());
        return Task.CompletedTask;
    }

    public Task PropertiesChangedAsync(CancellationToken ct) => Task.CompletedTask;

    public ValueTask DisposeAsync()
    {
        bus?.Dispose();
        return ValueTask.CompletedTask;
    }

    private static void Pixmaps(ref MessageWriter w, SniPixmap? pixmap)
    {
        var array = w.WriteArrayStart(DBusType.Struct);
        if (pixmap is not null)
        {
            w.WriteStructureStart();
            w.WriteInt32(pixmap.Width);
            w.WriteInt32(pixmap.Height);
            w.WriteArray(pixmap.Argb);
        }
        w.WriteArrayEnd(array);
    }

    private sealed class ItemHandler(SniItem item) : IPathMethodHandler
    {
        private static readonly string[] Names =
        [
            "Category", "Id", "Title", "Status", "WindowId", "IconName", "IconPixmap", "OverlayIconName", "OverlayIconPixmap",
            "AttentionIconName", "AttentionIconPixmap", "AttentionMovieName", "ToolTip", "ItemIsMenu", "Menu",
        ];

        public string Path => SniItem.ItemPath;

        public bool HandlesChildPaths => false;

        public ValueTask HandleMethodAsync(MethodContext context)
        {
            var request = context.Request;
            switch (request.InterfaceAsString, request.MemberAsString)
            {
                case (ItemIface, "Activate" or "SecondaryActivate" or "ContextMenu"):
                    var r = request.GetBodyReader();
                    var x = r.ReadInt32();
                    var y = r.ReadInt32();
                    item.Log?.Invoke($"{request.MemberAsString} {x} {y}");
                    if (request.MemberAsString == "Activate")
                    {
                        item.Activated?.Invoke(x, y);
                    }
                    EmptyReply(context);
                    break;
                case (ItemIface, "Scroll"):
                    EmptyReply(context);
                    break;
                case (PropsIface, "Get"):
                    var reader = request.GetBodyReader();
                    reader.ReadString();
                    var name = reader.ReadString();
                    {
                        var w = context.CreateReplyWriter("v");
                        Variant(ref w, name);
                        context.Reply(w.CreateMessage());
                        w.Dispose();
                    }
                    break;
                case (PropsIface, "GetAll"):
                    {
                        var w = context.CreateReplyWriter("a{sv}");
                        var dict = w.WriteDictionaryStart();
                        foreach (var key in Names)
                        {
                            w.WriteDictionaryEntryStart();
                            w.WriteString(key);
                            Variant(ref w, key);
                        }
                        w.WriteDictionaryEnd(dict);
                        context.Reply(w.CreateMessage());
                        w.Dispose();
                    }
                    break;
                default:
                    context.ReplyUnknownMethodError();
                    break;
            }
            return ValueTask.CompletedTask;
        }

        private void Variant(ref MessageWriter w, string name)
        {
            switch (name)
            {
                case "Category":
                    w.WriteVariantString("ApplicationStatus");
                    break;
                case "Id":
                    w.WriteVariantString(item.Id);
                    break;
                case "Title":
                    w.WriteVariantString(item.Title);
                    break;
                case "Status":
                    w.WriteVariantString("Active");
                    break;
                case "WindowId":
                    w.WriteVariantUInt32(0);
                    break;
                case "IconName" or "OverlayIconName" or "AttentionIconName" or "AttentionMovieName":
                    w.WriteVariantString("");
                    break;
                case "IconPixmap":
                    w.WriteSignature("a(iiay)");
                    Pixmaps(ref w, item.Icon);
                    break;
                case "OverlayIconPixmap" or "AttentionIconPixmap":
                    w.WriteSignature("a(iiay)");
                    Pixmaps(ref w, null);
                    break;
                case "ToolTip":
                    w.WriteSignature("(sa(iiay)ss)");
                    w.WriteStructureStart();
                    w.WriteString("");
                    Pixmaps(ref w, null);
                    w.WriteString(item.Title);
                    w.WriteString("");
                    break;
                case "ItemIsMenu":
                    w.WriteVariantBool(item.ItemIsMenu);
                    break;
                case "Menu":
                    w.WriteVariantObjectPath(SniItem.MenuPath);
                    break;
            }
        }

        private static void EmptyReply(MethodContext context)
        {
            using var w = context.CreateReplyWriter(null);
            context.Reply(w.CreateMessage());
        }
    }

    private sealed class MenuHandler(SniItem item) : IPathMethodHandler
    {
        public string Path => SniItem.MenuPath;

        public bool HandlesChildPaths => false;

        public ValueTask HandleMethodAsync(MethodContext context)
        {
            var request = context.Request;
            switch (request.InterfaceAsString, request.MemberAsString)
            {
                case (MenuIface, "GetLayout"):
                    {
                        var w = context.CreateReplyWriter("u(ia{sv}av)");
                        w.WriteUInt32(1);
                        Node(ref w, 0, null);
                        context.Reply(w.CreateMessage());
                        w.Dispose();
                    }
                    break;
                case (MenuIface, "AboutToShow"):
                    item.Log?.Invoke("AboutToShow");
                    {
                        var w = context.CreateReplyWriter("b");
                        w.WriteBool(false);
                        context.Reply(w.CreateMessage());
                        w.Dispose();
                    }
                    break;
                case (MenuIface, "Event"):
                    var r = request.GetBodyReader();
                    var id = r.ReadInt32();
                    item.Log?.Invoke($"Event {id} {r.ReadString()}");
                    {
                        var w = context.CreateReplyWriter(null);
                        context.Reply(w.CreateMessage());
                        w.Dispose();
                    }
                    break;
                case (PropsIface, "GetAll"):
                    {
                        var w = context.CreateReplyWriter("a{sv}");
                        var dict = w.WriteDictionaryStart();
                        w.WriteDictionaryEntryStart();
                        w.WriteString("Version");
                        w.WriteVariantUInt32(3);
                        w.WriteDictionaryEntryStart();
                        w.WriteString("TextDirection");
                        w.WriteVariantString("ltr");
                        w.WriteDictionaryEntryStart();
                        w.WriteString("Status");
                        w.WriteVariantString("normal");
                        w.WriteDictionaryEnd(dict);
                        context.Reply(w.CreateMessage());
                        w.Dispose();
                    }
                    break;
                default:
                    context.ReplyUnknownMethodError();
                    break;
            }
            return ValueTask.CompletedTask;
        }

        private static void Node(ref MessageWriter w, int id, string? label)
        {
            w.WriteStructureStart();
            w.WriteInt32(id);
            var props = w.WriteDictionaryStart();
            w.WriteDictionaryEntryStart();
            w.WriteString(label is null ? "children-display" : "label");
            w.WriteVariantString(label ?? "submenu");
            w.WriteDictionaryEnd(props);
            var children = w.WriteArrayStart(DBusType.Variant);
            if (label is null)
            {
                for (var i = 0; i < SniItem.MenuLabels.Length; i++)
                {
                    w.WriteSignature("(ia{sv}av)");
                    Node(ref w, i + 1, SniItem.MenuLabels[i]);
                }
            }
            w.WriteArrayEnd(children);
        }
    }
}

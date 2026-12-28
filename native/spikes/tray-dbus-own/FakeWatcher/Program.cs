using Dg.Spikes.OwnDBus;

var address = args.Length > 0 ? args[0] : null;
using var stop = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) =>
{
    e.Cancel = true;
    stop.Cancel();
};
await using var bus = await DBusConnection.ConnectAsync(address, stop.Token);
bus.OnCall = call =>
{
    if (call.Member == "RegisterStatusNotifierItem")
    {
        var r = call.BodyReader();
        Console.WriteLine($"registered {r.String()}");
        return ValueTask.FromResult<Message?>(call.ReplyTo("", []));
    }
    return ValueTask.FromResult<Message?>(null);
};
await bus.RequestNameAsync("org.kde.StatusNotifierWatcher", stop.Token);
Console.WriteLine("watcher ready");
try
{
    await Task.Delay(Timeout.Infinite, stop.Token);
}
catch (OperationCanceledException) { }

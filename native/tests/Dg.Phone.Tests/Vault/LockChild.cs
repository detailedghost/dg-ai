#pragma warning disable CA2255
using System.Runtime.CompilerServices;
using Dg.Phone.Vault;

namespace Dg.Phone.Tests.Vault;

internal static class LockChild
{
    public const string Marker = "--dg-lock-child";

    [ModuleInitializer]
    internal static void Dispatch()
    {
        var args = Environment.GetCommandLineArgs();
        var at = Array.IndexOf(args, Marker);
        if (at >= 0 && args.Length == at + 5)
            Environment.Exit(Run(args[at + 1], args[at + 2], args[at + 3], args[at + 4]));
    }

    private static int Run(string root, string name, string mode, string label)
    {
        string At(string file) => Path.Join(root, $"{label}.{file}");
        void PauseAt(string point)
        {
            File.WriteAllText(At(point), "");
            WaitFor(At($"{point}.go"));
        }

        switch (mode)
        {
            case "break":
                FileLock.TryAcquire(
                    root,
                    name,
                    seams: new LockMoveSeams(() => PauseAt("before"), () => PauseAt("after"))
                );
                File.WriteAllText(At("done"), "");
                return 0;
            case "hold":
                IDisposable? held = null;
                for (var attempt = 0; attempt < 3 && held is null; attempt++)
                    held = FileLock.TryAcquire(root, name);
                File.WriteAllText(At(held is null ? "refused" : "owner"), "");
                WaitFor(At("stop"));
                held?.Dispose();
                return 0;
            case "crash":
                return Crash(root, name, label);
            default:
                return 64;
        }
    }

    private static int Crash(string root, string name, string label)
    {
        var deadline = Environment.TickCount64 + 30_000;
        while (Environment.TickCount64 < deadline)
        {
            if (FileLock.TryAcquire(root, name) is null)
            {
                Thread.Sleep(Random.Shared.Next(3));
                continue;
            }
            var busy = Path.Join(root, "busy");
            try
            {
                using var created = new FileStream(busy, FileMode.CreateNew);
            }
            catch (IOException)
            {
                File.WriteAllText(Path.Join(root, $"overlap.{Guid.NewGuid():N}"), label);
            }
            Thread.Sleep(Random.Shared.Next(3));
            File.Delete(busy);
            File.WriteAllText(Path.Join(root, $"turn.{Guid.NewGuid():N}"), label);
            return 0;
        }
        return 3;
    }

    private static void WaitFor(string path)
    {
        while (!File.Exists(path))
            Thread.Sleep(2);
    }
}

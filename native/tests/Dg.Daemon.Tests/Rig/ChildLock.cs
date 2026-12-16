namespace Dg.Daemon.Tests.Rig;

internal sealed class ChildLock : IDisposable
{
    private readonly string _gate = Directory.CreateTempSubdirectory("dg-lock-gate-").FullName;
    private Task<Dg.Core.Process.CaptureResult>? _child;
    private bool _released;

    public static ChildLock Hold(string dbPath, string statement)
    {
        var holder = new ChildLock();
        holder._child = StoreChildMode.SpawnLockHolder(dbPath, statement, holder._gate);
        var locked = Path.Combine(holder._gate, "locked");
        var deadline = DateTime.UtcNow.AddSeconds(60);
        while (!File.Exists(locked))
        {
            if (holder._child.IsCompleted)
                Assert.Fail($"the lock holder exited early: {System.Text.Encoding.UTF8.GetString(holder._child.Result.Stderr.Span)}");
            if (DateTime.UtcNow > deadline)
                Assert.Fail("the lock holder never took its lock");
            Thread.Sleep(5);
        }
        return holder;
    }

    public void Release()
    {
        if (_released)
            return;
        _released = true;
        File.WriteAllText(Path.Combine(_gate, "release"), "release");
        Assert.Equal(0, _child!.GetAwaiter().GetResult().Status);
    }

    public void Dispose()
    {
        Release();
        Directory.Delete(_gate, recursive: true);
    }
}

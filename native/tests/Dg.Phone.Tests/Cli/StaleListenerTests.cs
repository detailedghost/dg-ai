using System.Diagnostics;
using Dg.Core.Paths;
using Dg.Phone.Lifecycle;
using Dg.Phone.Listener;
using Dg.Phone.Tests.Listener;

namespace Dg.Phone.Tests.Cli;

public sealed class StaleListenerTests : IDisposable
{
    private static readonly KeyPub[] Keys = [new("default", "aa11")];

    private readonly string _root = Directory.CreateTempSubdirectory("dg-phone-stale-").FullName;
    private readonly DgPaths _paths;
    private Process? _other;

    public StaleListenerTests()
    {
        _paths = PidTestPaths.In(_root);
        Directory.CreateDirectory(_paths.PhoneRoot);
    }

    public void Dispose()
    {
        if (_other is not null)
        {
            _other.Kill();
            _other.WaitForExit();
            _other.Dispose();
        }
        Directory.Delete(_root, recursive: true);
    }

    private int LiveListener()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the other listener is a POSIX sleep");
        _other = Process.Start(new ProcessStartInfo("sleep", "30"))!;
        return _other.Id;
    }

    private void Record(int pid, string? version, string? keys) =>
        File.WriteAllText(
            PidFile.PathIn(_paths),
            $$"""{"pid":{{pid}}{{(version is null ? "" : $",\"version\":\"{version}\"")}}{{(keys is null ? "" : $",\"keys\":\"{keys}\"")}}}"""
        );

    private static HolderVerdict Ours(int pid) => HolderVerdict.Ours;

    [Fact]
    public void Check_NoPidFile_IsNotStale()
    {
        Assert.False(StaleListener.Check(_paths, "1.0.0", Keys, Ours));
    }

    [Fact]
    public void Check_PidFileOfThisProcess_IsNotStale()
    {
        Record(Environment.ProcessId, "0.0.1", "other");

        Assert.False(StaleListener.Check(_paths, "1.0.0", Keys, Ours));
    }

    [Fact]
    public void Check_PidFileOfADeadProcess_IsNotStale()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the dead process is a POSIX shell");
        using var child = Process.Start(new ProcessStartInfo("/bin/sh", ["-c", "exit 0"]))!;
        child.WaitForExit();
        Record(child.Id, "0.0.1", "other");

        Assert.False(StaleListener.Check(_paths, "1.0.0", Keys, Ours));
    }

    [Fact]
    public void Check_LiveListenerOfAnotherVersion_IsStale()
    {
        Record(LiveListener(), "0.9.0", PidFile.Fingerprint(Keys));

        Assert.True(StaleListener.Check(_paths, "1.0.0", Keys, Ours));
    }

    [Fact]
    public void Check_LiveListenerOfAnotherKeySet_IsStale()
    {
        Record(LiveListener(), "1.0.0", PidFile.Fingerprint([new KeyPub("default", "bb22")]));

        Assert.True(StaleListener.Check(_paths, "1.0.0", Keys, Ours));
    }

    [Fact]
    public void Check_LiveListenerOfTheSameVersionAndKeys_IsNotStale()
    {
        Record(LiveListener(), "1.0.0", PidFile.Fingerprint(Keys));

        Assert.False(StaleListener.Check(_paths, "1.0.0", Keys, Ours));
    }

    [Fact]
    public void Check_RecordWithNoKeyFingerprint_ComparesTheVersionOnly()
    {
        Record(LiveListener(), "1.0.0", null);

        Assert.False(StaleListener.Check(_paths, "1.0.0", Keys, Ours));
    }

    [Fact]
    public void Check_LiveProcessThatIsNotAListener_IsNotStale()
    {
        Record(LiveListener(), "0.9.0", "other");

        Assert.False(StaleListener.Check(_paths, "1.0.0", Keys, static _ => HolderVerdict.Foreign));
    }

    [Fact]
    public void Check_UnreadablePidFile_IsNotStale()
    {
        File.WriteAllText(PidFile.PathIn(_paths), "{not json");

        Assert.False(StaleListener.Check(_paths, "1.0.0", Keys, Ours));
    }
}

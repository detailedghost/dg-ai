using Dg.Core.Plugins.Runtime;
using Dg.Core.Tests.Daemon;

namespace Dg.Core.Tests.Plugins.Runtime;

public sealed class FileIdentityTests
{
    [Fact]
    public void Of_HandleOfARegularFile_EqualsOfItsPath()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "a.log");
        File.WriteAllText(path, "x\n");

        using var handle = File.OpenHandle(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);

        Assert.NotEqual(0UL, FileIdentity.Of(handle));
        Assert.Equal(FileIdentity.Of(path), FileIdentity.Of(handle));
    }

    [Fact]
    public void Of_PathRenamedAwayAndRecreated_HandleKeepsTheOldIdentityAndPathGivesTheNewOne()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "a.log");
        File.WriteAllText(path, "old\n");
        using var handle = File.OpenHandle(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        var before = FileIdentity.Of(handle);

        File.Move(path, $"{path}.1");
        File.WriteAllText(path, "new\n");

        Assert.Equal(before, FileIdentity.Of(handle));
        Assert.NotEqual(before, FileIdentity.Of(path));
        Assert.Equal(before, FileIdentity.Of($"{path}.1"));
    }
}

namespace Dg.Daemon.Tests.Commands;

public sealed class LifecycleTokensTests
{
    [Fact]
    public void Apply_PathTokenWithSlashSuffix_UsesHostSeparatorsForTheWholePath()
    {
        using var rig = new LifecycleRig("linux");
        var tokens = new Tokens(rig, 1);

        Assert.Equal(Path.Combine(rig.Paths.DataDir, "bin", "current", "dg"), tokens.Apply("$DATA/bin/current/dg"));
        Assert.Equal(Path.Combine(rig.Paths.DaemonDir, "dg-daemon-wsl.task.xml"), tokens.Apply("$DAEMON_DIR/dg-daemon-wsl.task.xml"));
        Assert.Equal(
            Tokens.SystemdPath(Path.Combine(rig.HomeDir, ".config", "systemd", "user", "dg-daemon.service")),
            tokens.Apply("$HOME/.config/systemd/user/dg-daemon.service", Tokens.SystemdPath)
        );
        Assert.Equal(@"a\\b\\c", Tokens.SystemdPath(@"a\b\c"));
    }
}

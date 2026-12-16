using Dg.Daemon.Dispatch;

namespace Dg.Daemon.Tests.Dispatch;

public sealed class EnvAllowlistTests
{
    private static readonly Dictionary<string, string?> Daemon = new()
    {
        ["PATH"] = "/usr/bin",
        ["HOME"] = "/home/user",
        ["LANG"] = "en_US.UTF-8",
        ["TZ"] = "UTC",
        ["DG_DAEMON_NATIVE"] = "1",
        ["AWS_SECRET_ACCESS_KEY"] = "must-not-pass",
        ["SystemRoot"] = "C:\\Windows",
        ["TEMP"] = "C:\\Temp",
    };

    [Fact]
    public void BuildAllowedEnv_Posix_KeepsOnlyPathHomeLangAndTz()
    {
        var env = EnvAllowlist.BuildAllowedEnv(Daemon, windows: false);

        Assert.Equal(
            new Dictionary<string, string> { ["PATH"] = "/usr/bin", ["HOME"] = "/home/user", ["LANG"] = "en_US.UTF-8", ["TZ"] = "UTC" },
            env
        );
    }

    [Fact]
    public void BuildAllowedEnv_Windows_AddsTheWin32KeysThatAreSet()
    {
        var env = EnvAllowlist.BuildAllowedEnv(Daemon, windows: true);

        Assert.Equal("C:\\Windows", env["SystemRoot"]);
        Assert.Equal("C:\\Temp", env["TEMP"]);
        Assert.DoesNotContain("USERPROFILE", env.Keys);
        Assert.DoesNotContain("DG_DAEMON_NATIVE", env.Keys);
    }

    [Fact]
    public void BuildAllowedEnv_UnsetAllowedKey_IsAbsentNotEmpty()
    {
        var env = EnvAllowlist.BuildAllowedEnv(new Dictionary<string, string?> { ["PATH"] = "/bin" }, windows: false);

        Assert.Equal(["PATH"], env.Keys);
    }

    [Fact]
    public void BuildAllowedEnv_WindowsEnvironmentHoldingPath_KeepsItAsOnePathKey()
    {
        var daemon = new Dictionary<string, string?> { ["Path"] = "C:\\bin", ["SYSTEMROOT"] = "C:\\Windows", ["PathExt"] = ".EXE" };

        var env = EnvAllowlist.BuildAllowedEnv(daemon, windows: true);

        Assert.Equal("C:\\bin", env["PATH"]);
        Assert.Equal("C:\\bin", env["Path"]);
        Assert.Equal("C:\\Windows", env["SystemRoot"]);
        Assert.Equal(".EXE", env["PATHEXT"]);
        Assert.Equal(3, env.Count);
    }

    [Fact]
    public void BuildAllowedEnv_PosixEnvironmentHoldingPath_DoesNotTreatItAsPATH()
    {
        var env = EnvAllowlist.BuildAllowedEnv(new Dictionary<string, string?> { ["Path"] = "/x" }, windows: false);

        Assert.Empty(env);
    }
}

using System.Runtime.Versioning;
using Dg.Core.Process;

namespace Dg.Core.Tests.Process;

[UnsupportedOSPlatform("windows")]
public sealed class ExecutableCheckTests : IDisposable
{
    private readonly string _bin = Directory.CreateTempSubdirectory("dg-exec-check-").FullName;

    public void Dispose() => Directory.Delete(_bin, recursive: true);

    private string Make(string name, bool executable = true)
    {
        var path = Path.Combine(_bin, name);
        File.WriteAllText(path, "#!/bin/sh\nexit 0\n");
        File.SetUnixFileMode(path, executable ? UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute : UnixFileMode.UserRead | UnixFileMode.UserWrite);
        return path;
    }

    [Theory]
    [InlineData("sh")]
    [InlineData("bash")]
    [InlineData("SH")]
    [InlineData("zsh")]
    [InlineData("python")]
    [InlineData("python3")]
    [InlineData("python3.12")]
    [InlineData("python3.12.1")]
    [InlineData("perl5")]
    [InlineData("node20")]
    [InlineData("cmd.exe")]
    [InlineData("PowerShell.exe")]
    [InlineData("env")]
    [InlineData("ssh")]
    [InlineData("socat")]
    public void IsForbidden_ShellOrScriptHostIncludingVersionSuffixes_IsTrue(string name) =>
        Assert.True(ExecutableCheck.IsForbidden(name));

    [Theory]
    [InlineData("git")]
    [InlineData("shell")]
    [InlineData("python-config")]
    [InlineData("cmd2.exe")]
    [InlineData("tool")]
    [InlineData("")]
    public void IsForbidden_OtherNames_IsFalse(string name) =>
        Assert.False(ExecutableCheck.IsForbidden(name));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    public void Verdict_NoExecutable_SaysArgvZeroIsEmpty(string? executable) =>
        Assert.Equal("has no executable in argv[0]", ExecutableCheck.Verdict(executable, new ExecutableLookupResult(null, null)));

    [Fact]
    public void Verdict_NothingOnPath_NamesTheExecutable() =>
        Assert.Equal(
            "executable \"ghost\" does not resolve on PATH",
            ExecutableCheck.Verdict("ghost", new ExecutableLookupResult(null, null))
        );

    [Fact]
    public void Verdict_ResolvesToAnOrdinaryTool_IsNull() =>
        Assert.Null(ExecutableCheck.Verdict("git", new ExecutableLookupResult("/usr/bin/git", "/usr/bin/git")));

    [Fact]
    public void Verdict_ResolvedNameIsForbidden_NamesTheResolvedName() =>
        Assert.Equal(
            "resolves \"python3.12\" to forbidden shell or script host \"python3.12\"",
            ExecutableCheck.Verdict("python3.12", new ExecutableLookupResult("/usr/bin/python3.12", "/usr/bin/python3.12"))
        );

    [Fact]
    public void Verdict_LinkToAForbiddenTarget_NamesTheRealTarget() =>
        Assert.Equal(
            "resolves \"harmless\" to forbidden shell or script host \"dash\"",
            ExecutableCheck.Verdict("harmless", new ExecutableLookupResult("/opt/bin/harmless", "/usr/bin/dash"))
        );

    [Fact]
    public void Verdict_ForbiddenLinkNameAndForbiddenTarget_NamesTheLinkName() =>
        Assert.Equal(
            "resolves \"sh\" to forbidden shell or script host \"sh\"",
            ExecutableCheck.Verdict("sh", new ExecutableLookupResult("/bin/sh", "/usr/bin/dash"))
        );

    [Fact]
    public void Verdict_NoRealPath_UsesTheResolvedNameOnly()
    {
        Assert.Null(ExecutableCheck.Verdict("tool", new ExecutableLookupResult("/opt/bin/tool", null)));
        Assert.NotNull(ExecutableCheck.Verdict("bash", new ExecutableLookupResult("/opt/bin/bash", null)));
    }

    [Fact]
    public void Lookup_ExecutableOnThePinnedPath_GivesTheFullPathAndItsRealPath()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs POSIX executables and symlinks");
        var tool = Make("tool");
        File.CreateSymbolicLink(Path.Combine(_bin, "alias"), tool);

        var direct = ExecutableCheck.Lookup("tool", _bin);
        var linked = ExecutableCheck.Lookup("alias", _bin);

        Assert.Equal(tool, direct.ResolvedPath);
        Assert.Equal(tool, direct.RealPath);
        Assert.Equal(Path.Combine(_bin, "alias"), linked.ResolvedPath);
        Assert.Equal(tool, linked.RealPath);
    }

    [Fact]
    public void Lookup_MissingOrNotExecutableFile_GivesNothing()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs POSIX file modes");
        Make("plain", executable: false);

        Assert.Null(ExecutableCheck.Lookup("plain", _bin).ResolvedPath);
        Assert.Null(ExecutableCheck.Lookup("absent", _bin).ResolvedPath);
        Assert.Null(ExecutableCheck.Lookup("tool", "").ResolvedPath);
    }

    [Fact]
    public void Lookup_ThenVerdict_RefusesASymlinkToAForbiddenHost()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs POSIX executables and symlinks");
        var host = Make("bash");
        File.CreateSymbolicLink(Path.Combine(_bin, "harmless"), host);

        var verdict = ExecutableCheck.Verdict("harmless", ExecutableCheck.Lookup("harmless", _bin));

        Assert.Equal("resolves \"harmless\" to forbidden shell or script host \"bash\"", verdict);
    }
}

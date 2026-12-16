using Dg.Core.Paths;

namespace Dg.Core.Tests.Paths;

public sealed class ExecutableLookupTests : IDisposable
{
    private readonly string _bin = Directory.CreateTempSubdirectory("dg-which-bin-").FullName;
    private readonly string _other = Directory.CreateTempSubdirectory("dg-which-other-").FullName;

    public void Dispose()
    {
        Directory.Delete(_bin, recursive: true);
        Directory.Delete(_other, recursive: true);
    }

    private static Dictionary<string, string?> Env(string? path) => new() { ["PATH"] = path };

    private static string Plant(string directory, string name, bool executable = true)
    {
        var path = Path.Combine(directory, name);
        File.WriteAllText(path, "#!/bin/sh\n");
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(
                path,
                executable
                    ? UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute
                    : UnixFileMode.UserRead | UnixFileMode.UserWrite
            );
        return path;
    }

    [Fact]
    public void Which_ExecutableOnPath_ReturnsItsFullPath()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "unix modes");
        var planted = Plant(_bin, "dg-tool");

        Assert.Equal(planted, ExecutableLookup.Which("dg-tool", Env($"{_other}{Path.PathSeparator}{_bin}")));
    }

    [Fact]
    public void Which_BareNameNotOnPath_IsNull()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "unix modes");
        Plant(_bin, "dg-tool");

        Assert.Null(ExecutableLookup.Which("dg-tool", Env(_other)));
    }

    [Fact]
    public void Which_NonExecutableFileOnPath_IsSkipped()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "unix modes");
        Plant(_other, "dg-tool", executable: false);
        var planted = Plant(_bin, "dg-tool");

        Assert.Equal(planted, ExecutableLookup.Which("dg-tool", Env($"{_other}{Path.PathSeparator}{_bin}")));
    }

    [Fact]
    public void Which_OnlyOtherExecuteBitForTheOwner_IsSkipped()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows() || Environment.UserName == "root", "effective access needs a non-root unix user");
        var foreign = Path.Combine(_other, "dg-tool");
        File.WriteAllText(foreign, "#!/bin/sh\n");
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(foreign, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead | UnixFileMode.OtherExecute);
        var planted = Plant(_bin, "dg-tool");

        Assert.Null(ExecutableLookup.Which(foreign, Env(null)));
        Assert.Equal(planted, ExecutableLookup.Which("dg-tool", Env($"{_other}{Path.PathSeparator}{_bin}")));
    }

    [Theory]
    [InlineData(0x1A1, false)]
    [InlineData(0x1ED, true)]
    [InlineData(0x1C0, true)]
    [System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
    public void Which_ModeBits_DecideResolutionByEffectiveUserExecute(int mode, bool resolves)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows() || Environment.UserName == "root", "effective access needs a non-root unix user");
        var planted = Plant(_bin, "dg-tool");
        File.SetUnixFileMode(planted, (UnixFileMode)mode);
        var expected = resolves ? planted : null;

        Assert.Equal(expected, ExecutableLookup.Which(planted, Env(null)));
        Assert.Equal(expected, ExecutableLookup.Which("dg-tool", Env(_bin)));
    }

    [Fact]
    [System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
    public void Which_Mode0000_IsNeverExecutable()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "unix modes");
        var planted = Plant(_bin, "dg-tool");
        File.SetUnixFileMode(planted, UnixFileMode.None);

        Assert.Null(ExecutableLookup.Which(planted, Env(null)));
        Assert.Null(ExecutableLookup.Which("dg-tool", Env(_bin)));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    public void Which_PathMissingOrEmpty_IsNull(string? path) =>
        Assert.Null(ExecutableLookup.Which("sh", Env(path)));

    [Fact]
    public void Which_NoPathVariable_IsNull() =>
        Assert.Null(ExecutableLookup.Which("sh", new Dictionary<string, string?>()));

    [Fact]
    public void Which_NameWithASlash_IsUsedAsGivenWhenExecutable()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "unix modes");
        var planted = Plant(_bin, "dg-tool");
        var inert = Plant(_bin, "dg-inert", executable: false);

        Assert.Equal(planted, ExecutableLookup.Which(planted, Env(null)));
        Assert.Null(ExecutableLookup.Which(inert, Env(null)));
        Assert.Null(ExecutableLookup.Which(Path.Combine(_bin, "missing"), Env(null)));
    }

    [Fact]
    public void Which_WindowsPathWithBackslashes_IsUsedAsGivenWithoutAPathVariable()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "backslash is a path separator only on Windows");
        var planted = Plant(_bin, "dg-tool.exe");

        Assert.Equal(planted, ExecutableLookup.Which(planted, Env(null)));
        Assert.Null(ExecutableLookup.Which(Path.Combine(_bin, "missing.exe"), Env(null)));
    }

    [Fact]
    public void Which_ProcessPathOverload_FindsShAndNotAnUnknownName()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "unix modes");

        Assert.NotNull(ExecutableLookup.Which("sh"));
        Assert.Null(ExecutableLookup.Which($"dg-no-such-program-{Guid.NewGuid():N}"));
    }
}

using Dg.Core.Paths;

namespace Dg.Core.Tests.Paths;

public sealed class ProcessEnvironmentTests
{
    private static readonly Dictionary<string, string?> Mixed = new(StringComparer.Ordinal) { ["Path"] = "C:\\bin" };

    [Fact]
    public void Get_WindowsLookupOfPathOverAnOrdinalDictionaryHoldingPath_FindsTheValue()
    {
        Assert.Equal("C:\\bin", ProcessEnvironment.Get(Mixed, "PATH", windows: true));
    }

    [Fact]
    public void Get_PosixLookupOfPathOverADictionaryHoldingPath_FindsNothing()
    {
        Assert.Null(ProcessEnvironment.Get(Mixed, "PATH", windows: false));
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(false, false)]
    public void Has_KeyWithANullValue_IsPresentOnlyWhenTheNameMatches(bool windows, bool expected)
    {
        var env = new Dictionary<string, string?>(StringComparer.Ordinal) { ["Path"] = null };

        Assert.Equal(expected, ProcessEnvironment.Has(env, "PATH", windows));
        Assert.True(ProcessEnvironment.Has(env, "Path", windows));
        Assert.False(ProcessEnvironment.Has(env, "HOME", windows));
    }

    [Fact]
    public void ComparerFor_Windows_TreatsPathAndPATHAsOneKey()
    {
        var env = new Dictionary<string, string>(ProcessEnvironment.ComparerFor(windows: true)) { ["Path"] = "a" };
        env["PATH"] = "b";

        Assert.Single(env);
        Assert.Equal("b", env["path"]);
    }

    [Fact]
    public void Capture_OnWindows_ResolvesPathWhateverItsCase()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "the Windows environment is case-insensitive");

        Assert.NotNull(ProcessEnvironment.Capture()["PATH"]);
        Assert.NotNull(ProcessEnvironment.Capture()["path"]);
    }
}

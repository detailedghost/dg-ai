using Dg.Phone.Listener;

namespace Dg.Phone.Tests.Listener;

[Collection(WorkingDirectoryCollection.Name)]
public sealed class SystemToolTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-phone-system-tool-").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    [Fact]
    public void Capture_ProgramOnPath_ReturnsItsOutput()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");

        Assert.Equal("hi\n", SystemTool.Capture("sh", ["-c", "echo hi"]));
    }

    [Fact]
    public void Capture_NonZeroExit_ReturnsNull()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");

        Assert.Null(SystemTool.Capture("sh", ["-c", "echo hi; exit 3"]));
    }

    [Fact]
    public void Capture_BareNameOnlyInTheWorkingDirectory_IsNotRun()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");
        using var planted = new PlantedProgram(_dir);
        string? output;
        using (new WorkingDirectoryScope(_dir))
            output = SystemTool.Capture(planted.Name, []);

        Assert.Null(output);
        Assert.False(planted.Ran);
    }

    [Fact]
    public void Capture_BareNameOnlyInTheApplicationDirectory_IsNotRun()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");
        using var planted = new PlantedProgram(AppContext.BaseDirectory);

        Assert.Null(SystemTool.Capture(planted.Name, []));
        Assert.False(planted.Ran);
    }

    [Fact]
    public void Lookup_PlantedProgramOutsidePath_IsUnknownAndNeverRuns()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");
        using var planted = new PlantedProgram(_dir);
        AProcessArgs result;
        using (new WorkingDirectoryScope(_dir))
            result = LockHolder.Lookup(planted.Name, ["-o", "command=", "-p", "1"]);

        Assert.IsType<ProcessUnknown>(result);
        Assert.False(planted.Ran);
    }

    [Fact]
    public void Lookup_ProgramOnPath_ReturnsItsWords()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");

        var result = LockHolder.Lookup("sh", ["-c", "echo dg agent phone listen"]);

        Assert.Equal(
            ["dg", "agent", "phone", "listen"],
            Assert.IsType<ProcessWords>(result).Words
        );
    }
}

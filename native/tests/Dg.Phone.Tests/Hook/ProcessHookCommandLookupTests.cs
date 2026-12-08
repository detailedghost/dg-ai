using Dg.Phone.Hook;

namespace Dg.Phone.Tests.Hook;

[Collection(WorkingDirectoryCollection.Name)]
public sealed class ProcessHookCommandLookupTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-phone-hook-lookup-").FullName;
    private readonly ProcessHookCommand _command = new();

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    [Fact]
    public async Task RunAsync_BareNameOnlyInTheWorkingDirectory_IsNotRunAndFails()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");
        using var planted = new PlantedProgram(_dir);
        bool ok;
        using (new WorkingDirectoryScope(_dir))
            ok = await _command.RunAsync(new HookTarget([planted.Name], 5000), "{}");

        Assert.False(ok);
        Assert.False(planted.Ran);
    }

    [Fact]
    public async Task RunAsync_BareNameOnlyInTheApplicationDirectory_IsNotRunAndFails()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");
        using var planted = new PlantedProgram(AppContext.BaseDirectory);

        var ok = await _command.RunAsync(new HookTarget([planted.Name], 5000), "{}");

        Assert.False(ok);
        Assert.False(planted.Ran);
    }

    [Fact]
    public async Task RunAsync_RelativePathWithASlash_RunsTheFileFromTheWorkingDirectory()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");
        using var planted = new PlantedProgram(_dir);
        bool ok;
        using (new WorkingDirectoryScope(_dir))
            ok = await _command.RunAsync(new HookTarget([$"./{planted.Name}"], 5000), "{}");

        Assert.True(ok);
        Assert.True(planted.Ran);
    }
}

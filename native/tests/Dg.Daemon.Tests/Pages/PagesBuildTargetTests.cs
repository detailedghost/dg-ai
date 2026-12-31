using System.Diagnostics;

namespace Dg.Daemon.Tests.Pages;

public sealed class PagesBuildTargetTests : IDisposable
{
    private const string Message = "pkg/pages/dist is missing. Run bun pkg/pages/build.ts from the repo root.";
    private static readonly string[] Files = ["chat.html", "board.html", "secret.html", "settings.html", "chat.js", "board.js", "secret.js", "settings.js"];
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-pages-dist-").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private static string Project => RepoPaths.Combine("native", "src", "Dg.Daemon", "Dg.Daemon.csproj");

    private static (int Code, string Output) MsBuild(params string[] arguments)
    {
        var info = new ProcessStartInfo("dotnet") { RedirectStandardOutput = true, RedirectStandardError = true };
        info.ArgumentList.Add("msbuild");
        info.ArgumentList.Add(Project);
        info.ArgumentList.Add("-nologo");
        info.ArgumentList.Add("-verbosity:minimal");
        foreach (var argument in arguments)
            info.ArgumentList.Add(argument);
        info.Environment["DOTNET_CLI_TELEMETRY_OPTOUT"] = "1";
        info.Environment["DOTNET_NOLOGO"] = "1";
        using var process = Process.Start(info)!;
        var output = process.StandardOutput.ReadToEndAsync();
        var error = process.StandardError.ReadToEndAsync();
        Assert.True(process.WaitForExit(TimeSpan.FromMinutes(2)), "msbuild did not finish");
        return (process.ExitCode, output.Result + error.Result);
    }

    private void Fill(IEnumerable<string> names)
    {
        foreach (var name in names)
            File.WriteAllText(Path.Combine(_dir, name), name);
    }

    [Fact]
    public void CheckPagesDist_NoFilesAtAll_FailsWithTheNamedMessage()
    {
        var (code, output) = MsBuild("-t:CheckPagesDist", $"-p:DgPagesDist={_dir}");

        Assert.NotEqual(0, code);
        Assert.Contains(Message, output, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("chat.html")]
    [InlineData("secret.js")]
    [InlineData("settings.html")]
    [InlineData("settings.js")]
    public void CheckPagesDist_OneOfTheEightMissing_FailsWithTheNamedMessage(string missing)
    {
        Fill(Files.Where(name => name != missing));

        var (code, output) = MsBuild("-t:CheckPagesDist", $"-p:DgPagesDist={_dir}");

        Assert.NotEqual(0, code);
        Assert.Contains(Message, output, StringComparison.Ordinal);
    }

    [Fact]
    public void PrepareForBuild_MissingDist_FailsSoARealBuildStopsBeforeCompile()
    {
        var (code, output) = MsBuild("-t:PrepareForBuild", "-p:Configuration=Release", $"-p:DgPagesDist={_dir}");

        Assert.NotEqual(0, code);
        Assert.Contains(Message, output, StringComparison.Ordinal);
    }

    [Fact]
    public void CheckPagesDist_AllEightPresent_Passes()
    {
        Fill(Files);

        var (code, output) = MsBuild("-t:CheckPagesDist", $"-p:DgPagesDist={_dir}");

        Assert.True(code == 0, output);
    }

    [Fact]
    public void CheckPagesDist_TheRealDist_Passes()
    {
        var (code, output) = MsBuild("-t:CheckPagesDist");

        Assert.True(code == 0, output);
    }

    [Fact]
    public void PropertyEvaluation_WithNoBuild_DoesNotFailWhenTheDistIsMissing()
    {
        var (code, output) = MsBuild("-getProperty:DgPagesDist", $"-p:DgPagesDist={_dir}");

        Assert.True(code == 0, output);
        Assert.Contains(_dir, output, StringComparison.Ordinal);
    }

    [Fact]
    public void RealDist_StaysUntouchedByThisTest()
    {
        var before = Directory.GetFiles(RepoPaths.Combine("pkg", "pages", "dist")).Length;

        MsBuild("-t:CheckPagesDist", $"-p:DgPagesDist={_dir}");

        Assert.Equal(before, Directory.GetFiles(RepoPaths.Combine("pkg", "pages", "dist")).Length);
    }
}

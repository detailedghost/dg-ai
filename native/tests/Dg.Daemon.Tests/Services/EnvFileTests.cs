using System.Diagnostics;
using Dg.Core.Json;
using Dg.Daemon.Services;
using Dg.Daemon.Tests.Jobs;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Services;

public sealed class EnvFileTests : IDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(10);
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-envfile-").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private string Write(string text, UnixFileMode mode = UnixFileMode.UserRead | UnixFileMode.UserWrite)
    {
        var path = Path.Combine(_dir, $"{Guid.NewGuid():N}.env");
        File.WriteAllText(path, text);
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, mode);
        return path;
    }

    public static TheoryData<string> ParseRows => JobFixtures.Names("env-file", "parse");

    public static TheoryData<string> LoadRows => JobFixtures.Names("env-file", "load");

    private static void AssertSame(JsValue expect, WireResult<IReadOnlyDictionary<string, string>> actual, string path = "")
    {
        Assert.Equal(expect.Flag("ok"), actual.IsOk);
        if (actual.IsOk)
            Assert.Equal(expect.At("env").Properties.ToDictionary(pair => pair.Key, pair => pair.Value.AsString()), actual.Value);
        else
            Assert.Equal(expect.Text("error"), path.Length == 0 ? actual.Error : actual.Error!.Replace(path, "{path}", StringComparison.Ordinal));
    }

    [Theory]
    [MemberData(nameof(ParseRows))]
    public void Parse_FixtureRow_GivesTheBunEnvironmentOrError(string rowName)
    {
        var row = JobFixtures.Row("env-file", rowName);

        AssertSame(row.At("expect"), EnvFile.Parse(row.Text("text")));
    }

    [Theory]
    [MemberData(nameof(LoadRows))]
    public void Load_FixtureRow_GivesTheBunEnvironmentOrError(string rowName)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX mode bits");
        var row = JobFixtures.Row("env-file", rowName);
        var path = Write(row.Text("text"), (UnixFileMode)row.Long("mode"));

        AssertSame(row.At("expect"), EnvFile.Load(path), path);
    }

    [Fact]
    public void Load_MissingFile_FailsWithoutThrowing()
    {
        var loaded = EnvFile.Load(Path.Combine(_dir, "absent.env"));

        Assert.False(loaded.IsOk);
        Assert.False(string.IsNullOrEmpty(loaded.Error));
    }

    [Fact]
    public async Task Load_Fifo_IsRefusedAsNotRegularAndDoesNotBlock()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "named pipes made by mkfifo");
        var path = Path.Combine(_dir, "pipe.env");
        using (var make = Process.Start(new ProcessStartInfo("mkfifo", [path]) { UseShellExecute = false })!)
            await make.WaitForExitAsync(TestContext.Current.CancellationToken);

        var loaded = await Task.Run(() => EnvFile.Load(path), TestContext.Current.CancellationToken).WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.False(loaded.IsOk);
        Assert.Equal($"env file is not a regular file: {path}", loaded.Error);
    }
}

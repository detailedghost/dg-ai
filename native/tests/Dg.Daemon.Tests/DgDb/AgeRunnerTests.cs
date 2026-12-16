using System.Diagnostics;
using System.Runtime.Versioning;
using Dg.Core.Json;
using Dg.Daemon.DgDb;

namespace Dg.Daemon.Tests.DgDb;

public sealed class AgeRunnerTests
{
    private static readonly JsValue Age = AgeTestKit.Identity.At("age");

    private static void Posix() => Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake age is a POSIX shell script");

    [Fact]
    public void Run_DgAgeDirWithAge_RunsThatProgramWithTheArgumentsAndTheStdin()
    {
        Posix();
        using var tool = new FakeTool("age", AgeTestKit.Recording);

        var result = new AgeRunner(AgeTestKit.DirEnv(tool)).Run(["-d", "-i", "-", "in.age"], "stdin text\n");

        Assert.Equal(0, result.Code);
        Assert.Equal(AgeTestKit.FakeDek, System.Text.Encoding.UTF8.GetString(result.Stdout));
        Assert.Equal("-d\n-i\n-\nin.age\n", tool.Argv);
        Assert.Equal("stdin text\n", tool.Stdin);
    }

    [Fact]
    public void Run_NoDgAgeDirAndAgeOnPath_RunsTheProgramFromPath()
    {
        Posix();
        using var tool = new FakeTool("age", AgeTestKit.Recording);

        var result = new AgeRunner(AgeTestKit.PathEnv(tool)).Run(["--version"], null);

        Assert.Equal(0, result.Code);
        Assert.Equal("--version\n", tool.Argv);
    }

    [Fact]
    public void Run_EmptyDgAgeDir_IsTheSameAsUnset()
    {
        Posix();
        using var tool = new FakeTool("age", AgeTestKit.Recording);

        new AgeRunner(AgeTestKit.PathEnv(tool, ("DG_AGE_DIR", ""))).Run(["--version"], null);

        Assert.Equal("--version\n", tool.Argv);
    }

    [Fact]
    public void Run_DgAgeDirAndAgeOnPath_TheFolderWinsAndPathIsNotConsulted()
    {
        Posix();
        using var chosen = new FakeTool("age", "#!/bin/sh\nprintf chosen\n");
        using var other = new FakeTool("age", "#!/bin/sh\nprintf other\n");

        var env = AgeTestKit.PathEnv(other, ("DG_AGE_DIR", chosen.Directory));
        var result = new AgeRunner(env).Run(["x"], null);

        Assert.Equal("chosen", System.Text.Encoding.UTF8.GetString(result.Stdout));
    }

    [Fact]
    public void Run_RelativeDgAgeDir_FailsWithTheFixtureText()
    {
        var env = new Dictionary<string, string?> { ["DG_AGE_DIR"] = "relative/dir", ["PATH"] = "/usr/bin" };

        var thrown = Assert.Throws<AgeException>(() => new AgeRunner(env).Run(["--version"], null));

        Assert.Equal(Age.Text("relativeDir"), thrown.Message);
    }

    [Fact]
    public void Run_DgAgeDirWithoutAge_FailsWithTheFixtureTextAndDoesNotFallBackToPath()
    {
        Posix();
        using var onPath = new FakeTool("age", "#!/bin/sh\nprintf from-path\n");
        using var empty = new FakeTool("other", "#!/bin/sh\n");

        var env = AgeTestKit.PathEnv(onPath, ("DG_AGE_DIR", empty.Directory));
        var thrown = Assert.Throws<AgeException>(() => new AgeRunner(env).Run(["--version"], null));

        Assert.Equal(AgeTestKit.Expand(Age.Text("missingFile"), Path.Combine(empty.Directory, "age")), thrown.Message);
    }

    [Fact]
    public void Run_DgAgeDirWithADirectoryNamedAge_FailsWithTheMissingFileText()
    {
        using var empty = new FakeTool("other", "#!/bin/sh\n");
        Directory.CreateDirectory(Path.Combine(empty.Directory, "age"));

        var thrown = Assert.Throws<AgeException>(() => new AgeRunner(AgeTestKit.DirEnv(empty)).Run(["--version"], null));

        Assert.Equal(AgeTestKit.Expand(Age.Text("missingFile"), Path.Combine(empty.Directory, "age")), thrown.Message);
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void Run_AgeThatCannotStart_FailsWithTheFixtureText()
    {
        Posix();
        using var tool = new FakeTool("age", "not a program\n");
        File.SetUnixFileMode(Path.Combine(tool.Directory, "age"), UnixFileMode.UserRead | UnixFileMode.UserWrite);

        var thrown = Assert.Throws<AgeException>(() => new AgeRunner(AgeTestKit.DirEnv(tool)).Run(["--version"], null));

        Assert.Equal(Age.Text("cannotStart"), thrown.Message);
    }

    [Fact]
    public void Run_NoDgAgeDirAndNoAgeOnPath_FailsWithTheCannotStartText()
    {
        using var empty = new FakeTool("other", "#!/bin/sh\n");
        var env = new Dictionary<string, string?> { ["PATH"] = empty.Directory };

        var thrown = Assert.Throws<AgeException>(() => new AgeRunner(env).Run(["--version"], null));

        Assert.Equal(Age.Text("cannotStart"), thrown.Message);
    }

    [Fact]
    public void Run_NoPathAtAll_FailsWithTheCannotStartText()
    {
        var thrown = Assert.Throws<AgeException>(() => new AgeRunner(new Dictionary<string, string?>()).Run(["--version"], null));

        Assert.Equal(Age.Text("cannotStart"), thrown.Message);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    public void Run_AgeThatNeverExits_IsStoppedAfterTheLimitWithTheFixtureText(int row)
    {
        Posix();
        var timeout = Age.List("timeouts")[row];
        using var tool = new FakeTool("age", AgeTestKit.Hanging);
        var clock = Stopwatch.StartNew();

        var env = AgeTestKit.DirEnv(tool, ("DG_AGE_TIMEOUT_MS", timeout.Long("ms").ToString()));
        var thrown = Assert.Throws<AgeException>(() => new AgeRunner(env).Run(["-d"], null));

        Assert.Equal(timeout.Text("text"), thrown.Message);
        Assert.InRange(clock.ElapsedMilliseconds, timeout.Long("ms"), 20_000);
    }

    [Fact]
    public void DefaultTimeout_IsTheNumberOfSecondsInTheFixture() =>
        Assert.Equal(Age.Long("defaultTimeoutSeconds"), (long)AgeRunner.DefaultTimeout.TotalSeconds);

    [Theory]
    [InlineData(null, 30_000d)]
    [InlineData("", 30_000d)]
    [InlineData("0", 30_000d)]
    [InlineData("-5", 30_000d)]
    [InlineData("abc", 30_000d)]
    [InlineData("Infinity", 30_000d)]
    [InlineData("-Infinity", 30_000d)]
    [InlineData("NaN", 30_000d)]
    [InlineData("1e9999", 30_000d)]
    [InlineData("250", 250d)]
    [InlineData(" 1500 ", 1500d)]
    [InlineData("0.5", 0.5d)]
    [InlineData("1e3", 1000d)]
    [InlineData("1e300", int.MaxValue)]
    [InlineData("99999999999", int.MaxValue)]
    public void LimitMilliseconds_Value_FallsBackOrClamps(string? text, double expected)
    {
        var env = new Dictionary<string, string?> { ["DG_AGE_TIMEOUT_MS"] = text };

        Assert.Equal(expected, AgeRunner.LimitMilliseconds(env));
    }

    [Fact]
    public void Run_HugeTimeoutValue_DoesNotThrowFromTheTimerAndStillRuns()
    {
        Posix();
        using var tool = new FakeTool("age", "#!/bin/sh\nprintf done\n");

        var result = new AgeRunner(AgeTestKit.DirEnv(tool, ("DG_AGE_TIMEOUT_MS", "1e300"))).Run(["x"], null);

        Assert.Equal("done", System.Text.Encoding.UTF8.GetString(result.Stdout));
    }

    [Fact]
    public void Run_NonZeroExit_ReturnsTheCodeAndTheStderrWithoutThrowing()
    {
        Posix();
        using var tool = new FakeTool("age", "#!/bin/sh\nprintf 'first line\\nsecond line\\n' >&2\nexit 3\n");

        var result = new AgeRunner(AgeTestKit.DirEnv(tool)).Run(["x"], null);

        Assert.Equal(3, result.Code);
        Assert.Equal("first line\nsecond line\n", result.Stderr);
        Assert.Empty(result.Stdout);
        Assert.False(result.Overflowed);
    }

    [Fact]
    public void Run_StdoutPastTheCap_ReportsOverflowAndKeepsOnlyTheCap()
    {
        Posix();
        using var tool = new FakeTool("age", "#!/bin/sh\nhead -c 100000 /dev/zero\nsleep 30\n");

        var result = new AgeRunner(AgeTestKit.DirEnv(tool)).Run(["x"], null);

        Assert.True(result.Overflowed);
        Assert.Equal(AgeRunner.StdoutCap, result.Stdout.Length);
    }

    [Fact]
    public void Run_Child_GetsExactlyTheSeamEnvironmentAndNothingFromTheTestProcess()
    {
        Posix();
        using var tool = new FakeTool("age", AgeTestKit.Recording);

        new AgeRunner(AgeTestKit.DirEnv(tool, ("DG_MARKER", "seam-only"))).Run(["x"], null);

        var env = tool.Recorded("env.txt").Split('\n');
        Assert.Contains("DG_MARKER=seam-only", env);
        Assert.Contains($"DG_AGE_DIR={tool.Directory}", env);
        Assert.DoesNotContain(env, line => line.StartsWith("HOME=", StringComparison.Ordinal));
    }

    [Fact]
    public void Run_NullArguments_Throws() =>
        Assert.Throws<ArgumentNullException>(() => new AgeRunner(new Dictionary<string, string?>()).Run(null!, null));

    [Fact]
    public void Constructor_NullEnvironment_Throws() => Assert.Throws<ArgumentNullException>(() => new AgeRunner(null!));

    [Fact]
    public void AgeResult_ToString_ShowsNoOutputByte()
    {
        var result = new AgeResult(0, [0x41, 0x42, 0x43, 0x44], "stderr line");

        var text = result.ToString();

        Assert.DoesNotContain("ABCD", text, StringComparison.Ordinal);
        Assert.DoesNotContain("65", text, StringComparison.Ordinal);
        Assert.DoesNotContain("stderr line", text, StringComparison.Ordinal);
    }
}

[Collection(WorkingDirectoryCollection.Name)]
public sealed class AgeRunnerWorkingDirectoryTests : IDisposable
{
    private readonly string _previous = Directory.GetCurrentDirectory();

    public void Dispose() => Directory.SetCurrentDirectory(_previous);

    [Fact]
    public void Run_AgeFileInTheWorkingDirectoryAndNoneOnPath_IsNotRun()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        using var cwd = new FakeTool("age", "#!/bin/sh\ntouch \"$DIR/ran\"\n");
        using var emptyPath = new FakeTool("other", "#!/bin/sh\n");
        Directory.SetCurrentDirectory(cwd.Directory);
        var env = new Dictionary<string, string?> { ["PATH"] = emptyPath.Directory };

        var thrown = Assert.Throws<AgeException>(() => new AgeRunner(env).Run(["--version"], null));

        Assert.Equal(AgeTestKit.Identity.At("age").Text("cannotStart"), thrown.Message);
        Assert.False(File.Exists(Path.Combine(cwd.Directory, "ran")));
    }
}

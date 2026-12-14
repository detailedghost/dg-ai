using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using Dg.Daemon.Credentials;

namespace Dg.Daemon.Tests.Credentials;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class ExecAllowlistTests : IDisposable
{
    private const string Name = "pw/live.com/owa-auth";

    private readonly string _dir = Directory.CreateTempSubdirectory("dg-allow-").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private static string Hash(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));

    private string Tool(string? directory = null, string name = "tool.sh", string body = "#!/bin/sh\necho ok\n")
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX modes and shell scripts");
        var path = Path.Combine(directory ?? _dir, name);
        File.WriteAllText(path, body);
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return path;
    }

    private static string Line(string path, string? glob = null, bool anyArgs = false, string? pin = null)
    {
        var real = Path.GetFullPath(new FileInfo(path).ResolveLinkTarget(true)?.FullName ?? path);
        var quoted = real.Any(c => char.IsWhiteSpace(c) || c is '"' or '\\' or '#') ? $"\"{real.Replace("\\", "\\\\").Replace("\"", "\\\"")}\"" : real;
        return string.Join(' ', new[] { quoted, $"sha256={pin ?? Hash(File.ReadAllBytes(real))}", glob, anyArgs ? "allow-any-args" : null }.Where(part => part is not null));
    }

    private string Allowlist(params string[] lines)
    {
        var file = Path.Combine(_dir, "exec-allowlist");
        File.WriteAllText(file, string.Join('\n', lines));
        return file;
    }

    private static AExecAllowVerdict Check(string file, string command, string cwd, IReadOnlyList<string>? names = null, string? daemonPath = null) =>
        ExecAllowlist.Check(new ExecAllowRequest(file, command, cwd, names ?? [Name]) { DaemonPath = daemonPath });

    private static Allowed Ok(AExecAllowVerdict verdict) => Assert.IsType<Allowed>(verdict);

    private static string Refusal(AExecAllowVerdict verdict) => Assert.IsType<Refused>(verdict).Error;

    [Fact]
    public void Parse_PathPinGlobFlagAndComments_YieldsTheListedEntries()
    {
        var entries = ExecAllowlist.Parse("# c\n/opt/x sha256=AB pw/live.com/*\nrelative/path\n/bin/sh sha256=cd allow-any-args # x\n");

        Assert.Equal(
            [new ExecAllowEntry("/opt/x", "ab", "pw/live.com/*", false), new ExecAllowEntry("/bin/sh", "cd", null, true)],
            entries
        );
    }

    [Fact]
    public void Parse_DoubleQuotedPathWithSpacesAndEscapes_KeepsItWholeAndDropsABadQuote()
    {
        var entries = ExecAllowlist.Parse("\"/opt/my tools/a \\\"b\\\" \\\\ #c\" sha256=ab pw/x/* # note\n\"/opt/open sha256=ab\n\"/opt/x\"y sha256=ab\n");

        Assert.Equal([new ExecAllowEntry("/opt/my tools/a \"b\" \\ #c", "ab", "pw/x/*", false)], entries);
    }

    [Fact]
    public void Parse_CrlfLinesTabsAndLeadingBlanks_AreSplitLikeBun()
    {
        var entries = ExecAllowlist.Parse("  /opt/a\tsha256=AA\tpw/a/*\r\n\r\n#only a comment\r\n/opt/b sha256=bb allow-any-args\r\n");

        Assert.Equal([new ExecAllowEntry("/opt/a", "aa", "pw/a/*", false), new ExecAllowEntry("/opt/b", "bb", null, true)], entries);
    }

    [Fact]
    public void Parse_CommentStartsInsideAnUnquotedField_CutsTheLine()
    {
        var entries = ExecAllowlist.Parse("/opt/x#y sha256=ab\n/opt/z sha256=cd#ef\n");

        Assert.Equal([new ExecAllowEntry("/opt/x", null, null, false), new ExecAllowEntry("/opt/z", "cd", null, false)], entries);
    }

    [Theory]
    [InlineData("pw/*", "pw/x", true)]
    [InlineData("pw/*", "pw/live.com/owa-auth", false)]
    [InlineData("pw/live.com/*", "pw/live.com/owa-auth", true)]
    [InlineData("pw/*/owa-auth", "pw/live.com/owa-auth", true)]
    [InlineData("pw/live.com/o.a-auth", "pw/live.com/owa-auth", false)]
    [InlineData("pw/live.com/(x)", "pw/live.com/(x)", true)]
    [InlineData("pw/a+b/*", "pw/aab/x", false)]
    [InlineData("*", "pw", true)]
    public void GlobMatches_StarStaysInsideOneSegmentAndTheRestIsLiteral(string glob, string name, bool matches) =>
        Assert.Equal(matches, ExecAllowlist.GlobMatches(glob, name));

    [Theory]
    [InlineData("/bin/sh", true)]
    [InlineData("/usr/bin/curl", true)]
    [InlineData("/usr/bin/git", true)]
    [InlineData("/x/python3.12", true)]
    [InlineData("/x/node.exe", true)]
    [InlineData("/x/SSH", true)]
    [InlineData("/x/make", true)]
    [InlineData("/opt/tools/wrapper", false)]
    [InlineData("/x/gitx", false)]
    public void IsGeneralTool_BaseName_FollowsTheBunNameList(string path, bool general) =>
        Assert.Equal(general, ExecAllowlist.IsGeneralTool(path));

    [Theory]
    [InlineData("#!/usr/bin/curl -K\n", "/usr/bin/curl")]
    [InlineData("#!/usr/bin/env -S curl -K\n", "curl")]
    [InlineData("#!/usr/bin/env python3\nprint(1)\n", "python3")]
    [InlineData("#!/usr/bin/env FOO=1 bash\n", "bash")]
    [InlineData("#!/bin/sh\necho ok\n", "/bin/sh")]
    public void ShebangInterpreter_ShebangLine_NamesTheInterpreterWithEnvAndItsFlagsSkipped(string text, string expected) =>
        Assert.Equal(expected, ExecAllowlist.ShebangInterpreter(Encoding.UTF8.GetBytes(text)));

    [Theory]
    [InlineData("echo ok\n")]
    [InlineData("")]
    [InlineData("#")]
    public void ShebangInterpreter_NoShebangLine_IsNull(string text) =>
        Assert.Null(ExecAllowlist.ShebangInterpreter(Encoding.UTF8.GetBytes(text)));

    [Fact]
    public void Check_NoAllowlistFile_RefusesWithTheWrapperScriptHint()
    {
        var path = Tool();
        var file = Path.Combine(_dir, "exec-allowlist");

        var error = Refusal(Check(file, path, _dir));

        Assert.Equal(
            $"credentials exec runs commands with pw/ values only when {file} lists them. The file does not exist. The person makes a small fixed wrapper script that the agent cannot write, then runs dg credentials allow <script> [glob] and adds the line it prints.",
            error
        );
    }

    [Fact]
    public void Check_CommandThatIsNotListed_NamesTheResolvedPathAndTheFile()
    {
        var path = Tool();
        var file = Allowlist("/usr/bin/true");

        Assert.Equal($"{path} is not listed in {file} for {Name}. The person adds it there to allow it.", Refusal(Check(file, path, _dir)));
    }

    [Fact]
    public void Check_CommandThatDoesNotResolve_SaysItCouldNotFindIt()
    {
        var file = Allowlist("/usr/bin/true");

        Assert.Equal("credentials exec could not find nope-tool as an executable file.", Refusal(Check(file, "nope-tool", _dir, daemonPath: "/nonexistent")));
    }

    [Fact]
    public void Check_LineWithNoPin_AsksForTheSha256Pin()
    {
        var path = Tool();
        var file = Allowlist(path);

        Assert.Equal(
            $"{file} lists {path} without a sha256 pin. Run dg credentials allow {path} and use the line it prints.",
            Refusal(Check(file, path, _dir))
        );
    }

    [Fact]
    public void Check_PinnedCommand_IsAllowedAlsoThroughASymlinkARelativePathAndTheDaemonPath()
    {
        var path = Tool();
        var file = Allowlist(Line(path, "pw/live.com/*"));
        var link = Path.Combine(_dir, "link");
        File.CreateSymbolicLink(link, path);

        Assert.Equal(path, Ok(Check(file, path, _dir)).Path);
        Assert.Equal(path, Ok(Check(file, link, _dir)).Path);
        Assert.Equal(path, Ok(Check(file, "./tool.sh", _dir)).Path);
        Assert.Equal(path, Ok(Check(file, "tool.sh", "/", daemonPath: _dir)).Path);
        Assert.IsType<Refused>(Check(file, "tool.sh", "/", daemonPath: "/nonexistent"));
    }

    [Fact]
    public void Check_FileChangedAfterPinning_SaysTheHashChanged()
    {
        var path = Tool();
        var file = Allowlist(Line(path));
        File.AppendAllText(path, "echo changed\n");

        Assert.Equal(
            $"The sha256 of {path} changed since {file} pinned it, so credentials exec refuses it. The person checks the file, then pins it again with dg credentials allow.",
            Refusal(Check(file, path, _dir))
        );
    }

    [Fact]
    public void Check_StarGlob_MatchesWithinOneSegmentOnly()
    {
        var path = Tool();
        var file = Allowlist(Line(path, "pw/*"));

        Ok(Check(file, path, _dir, ["pw/x"]));
        Assert.IsType<Refused>(Check(file, path, _dir, ["pw/live.com/owa-auth"]));
    }

    [Fact]
    public void Check_SeparateLines_AllowSeparateNamesInOneCall()
    {
        var path = Tool();
        var file = Allowlist(Line(path, "pw/one.test/*"), Line(path, "pw/two.test/*"));

        Assert.Equal(path, Ok(Check(file, path, _dir, ["pw/one.test/a", "pw/two.test/b"])).Path);
        Assert.IsType<Refused>(Check(file, path, _dir, ["pw/one.test/a", "pw/three.test/c"]));
    }

    [Theory]
    [InlineData("sh")]
    [InlineData("curl")]
    [InlineData("git")]
    [InlineData("wget")]
    [InlineData("ssh")]
    [InlineData("find")]
    [InlineData("awk")]
    [InlineData("docker")]
    [InlineData("vim")]
    [InlineData("make")]
    public void Check_PinnedGeneralTool_NeedsAllowAnyArgs(string name)
    {
        var path = Tool(name: name);
        var file = Allowlist(Line(path));

        var error = Refusal(Check(file, path, _dir));

        Assert.Equal(
            $"{path} is a shell, interpreter or general tool whose arguments can run code or send data anywhere, so credentials exec refuses it with pw/ values even though {file} lists it. Only a line with allow-any-args allows it; prefer a small fixed wrapper script.",
            error
        );
        File.WriteAllText(file, Line(path, anyArgs: true));
        Ok(Check(file, path, _dir));
    }

    [Fact]
    public void Check_StaleLineBesideACurrentOne_IsIgnored()
    {
        var path = Tool();
        var file = Allowlist(Line(path));
        File.AppendAllText(path, "echo edited\n");
        File.AppendAllText(file, "\n" + Line(path) + "\n");

        Assert.Equal(path, Ok(Check(file, path, _dir)).Path);
    }

    [Fact]
    public void Check_EachNameNeedsACurrentPin()
    {
        var path = Tool();
        var file = Allowlist(Line(path, "pw/one.test/*"), Line(path, "pw/two.test/*", pin: new string('0', 64)));

        Ok(Check(file, path, _dir, ["pw/one.test/a"]));
        Assert.Contains("changed", Refusal(Check(file, path, _dir, ["pw/one.test/a", "pw/two.test/b"])), StringComparison.Ordinal);
    }

    [Fact]
    public void Check_UpperCasePin_IsFoldedBeforeTheCompare()
    {
        var path = Tool();
        var file = Allowlist(Line(path, pin: Hash(File.ReadAllBytes(path)).ToUpperInvariant()));

        Ok(Check(file, path, _dir));
    }

    [Fact]
    public void Check_Allowed_ReturnsTheExactBytesItHashed()
    {
        var path = Tool();
        var file = Allowlist(Line(path));

        Assert.Equal(File.ReadAllBytes(path), Ok(Check(file, path, _dir)).Bytes);
    }

    [Fact]
    public void Check_PinnedNpmLinkToANodeScript_NeedsAllowAnyArgsThroughTheInvokedName()
    {
        var cli = Tool(name: "npm-cli.js", body: "#!/usr/bin/env node\nconsole.log(1)\n");
        var link = Path.Combine(_dir, "npm");
        File.CreateSymbolicLink(link, cli);
        var file = Allowlist(Line(cli));

        Ok(Check(file, cli, _dir));
        Assert.Contains("allow-any-args", Refusal(Check(file, link, _dir)), StringComparison.Ordinal);
        Assert.Contains("allow-any-args", Refusal(Check(file, "npm", "/", daemonPath: _dir)), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("#!/usr/bin/curl -K\n", false)]
    [InlineData("#!/usr/bin/env -S curl -K\n", false)]
    [InlineData("#!/bin/sh\necho ok\n", true)]
    [InlineData("#!/usr/bin/env python3\nprint(1)\n", true)]
    public void Check_ShebangOfAPinnedScript_DecidesWhetherAnyArgsIsNeeded(string body, bool allowed)
    {
        var path = Tool(name: "wrapper", body: body);
        var file = Allowlist(Line(path));

        Assert.Equal(allowed, Check(file, path, _dir) is Allowed);
        File.WriteAllText(file, Line(path, anyArgs: true));
        Ok(Check(file, path, _dir));
    }

    [Fact]
    public async Task Check_FifoAsTheAllowlistFile_IsRefusedWithoutBlocking()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "mkfifo is POSIX");
        var path = Tool();
        var fifo = Path.Combine(_dir, "exec-allowlist");
        MakeFifo(fifo);

        var verdict = await RunWithoutBlocking(() => Check(fifo, path, _dir), fifo);

        Assert.IsType<Refused>(verdict);
    }

    [Fact]
    public async Task Check_FifoAsTheExecutable_IsRefusedWithoutBlocking()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "mkfifo is POSIX");
        var fifo = Path.Combine(_dir, "pipe-tool");
        MakeFifo(fifo);
        var file = Allowlist(fifo);

        var verdict = await RunWithoutBlocking(() => Check(file, fifo, _dir), fifo);

        Assert.IsType<Refused>(verdict);
    }

    private static void MakeFifo(string path)
    {
        using var process = Process.Start("mkfifo", [path])!;
        process.WaitForExit();
        Assert.Equal(0, process.ExitCode);
    }

    private static async Task<AExecAllowVerdict> RunWithoutBlocking(Func<AExecAllowVerdict> run, string fifo)
    {
        var task = Task.Run(run);
        try
        {
            return await task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        }
        catch (TimeoutException)
        {
            await Task.Run(() => File.OpenWrite(fifo).Dispose(), TestContext.Current.CancellationToken);
            throw new Xunit.Sdk.XunitException($"the check blocked on the FIFO {fifo}");
        }
    }
}

using Dg.Hooks.Defs.Pr;
using Dg.Hooks.Engine;

namespace Dg.Hooks.Tests.Pr;

public sealed class PrParityTests
{
    public static TheoryData<string> Names => PrFixtureCase.Names();

    [Theory]
    [MemberData(nameof(Names))]
    public async Task Run_Fixture_MatchesBunByteForByte(string name)
    {
        var fixture = PrFixtureCase.Load(name);
        Assert.SkipWhen(fixture.PosixOnly && OperatingSystem.IsWindows(), "needs a POSIX shell");
        var expected = PrFixtureCase.LoadExpected(name);

        var actual = await fixture.RunAsync();

        Assert.Equal(expected.Stdout, actual.Stdout);
        Assert.Equal(expected.Stderr, actual.Stderr);
        Assert.Equal(expected.Exit, actual.Exit);
        Assert.Equal(expected.After, actual.After);
    }

    [Fact]
    public void Fixtures_EveryCase_HasExpectedFile()
    {
        foreach (var file in Directory.GetFiles(PrFixtureCase.FixturesPath, "*.case.json"))
            Assert.True(File.Exists(file.Replace(".case.json", ".expected.json", StringComparison.Ordinal)), file);
    }

    [Fact]
    public void Create_Returns_ThreeHooksWithBunIds()
    {
        var ids = PrHooksRegistration.Create().Select(static hook => hook.Id).Order().ToArray();
        Assert.Equal(["pr-confirm", "pr-prose", "strip-ai-coauthors"], ids);
    }

    [Fact]
    public void Create_AppPromptHooks_HaveManifestIds()
    {
        var ids = PwRemoteApproveRegistration.Create().Select(static hook => hook.Id).Order().ToArray();
        Assert.Equal(["pw-remote-approve-claude", "pw-remote-approve-codex", "pw-remote-approve-qwen"], ids);
    }

    [Fact]
    public async Task Run_PlainForm_WritesMarkerWithMode0600AndRemovesExpiredOnes()
    {
        if (OperatingSystem.IsWindows())
            return;
        var root = Directory.CreateTempSubdirectory("dg-hooks-marker-").FullName;
        try
        {
            var scratch = Path.Combine(root, "scratch");
            Dictionary<string, string?> env = new(StringComparer.Ordinal)
            {
                ["HOME"] = root,
                ["AI_SCRATCH_DIR"] = scratch,
                ["DG_PATH_FENCE"] = root,
            };
            var hooks = Directory.CreateDirectory(Path.Combine(scratch, "hooks")).FullName;
            File.SetUnixFileMode(hooks, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            foreach (var (file, minutes) in new[] { ("pw-remote-approve.old", 11), ("pw-remote-approve.new", 9), ("other.old", 11) })
            {
                File.WriteAllText(Path.Combine(hooks, file), "{}");
                File.SetLastWriteTimeUtc(Path.Combine(hooks, file), DateTime.UtcNow.AddMinutes(-minutes));
            }
            var host = new PrHookHost(env, new StringWriter(), new StringWriter());
            var engine = new HookEngine(PwRemoteApproveRegistration.Create(host), new StringWriter(), new StringWriter());
            using var stdin = new MemoryStream(
                System.Text.Encoding.UTF8.GetBytes(
                    """{"tool_name":"Bash","tool_input":{"command":"dg pw --ext remote-approve https://example.org ABCD-EFGH"}}"""
                )
            );

            var exit = await engine.RunAsync("pw-remote-approve-claude", [], stdin, CancellationToken.None);

            Assert.Equal(0, exit);
            var names = Directory.GetFiles(hooks).Select(Path.GetFileName).ToArray();
            Assert.DoesNotContain("pw-remote-approve.old", names);
            Assert.Contains("pw-remote-approve.new", names);
            Assert.Contains("other.old", names);
            var marker = Assert.Single(Directory.GetFiles(hooks), static file => Path.GetFileName(file).Length > 60);
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(marker));
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }
}

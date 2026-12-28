using System.Runtime.Versioning;
using System.Text;
using Dg.Core.Output;
using Dg.Hooks.Defs.Text;
using Dg.Hooks.Engine;

namespace Dg.Hooks.Tests.Text;

[SupportedOSPlatform("linux")]
[SupportedOSPlatform("macos")]
public sealed class TrayConfigHookTests
{
    [Fact]
    public async Task Spelling_ValidTraySection_ExitsZeroWithNoWarning()
    {
        var root = Directory.CreateTempSubdirectory("dg-hook-tray-").FullName;
        try
        {
            var config = Path.Combine(root, "dg", "config", "config.toml");
            Directory.CreateDirectory(Path.GetDirectoryName(config)!);
            File.WriteAllText(config, "[tray]\nstyle = \"system\"\nmotion = \"still\"\n\n[hooks.spelling]\nlocale = \"en-GB\"\n");
            Dictionary<string, string?> env = new()
            {
                ["HOME"] = Path.Combine(root, "home"),
                ["DG_HOME"] = Path.Combine(root, "dg"),
                ["DG_PATH_FENCE"] = root,
                ["AI_SCRATCH_DIR"] = Path.Combine(root, "scratch"),
                ["CLAUDE_CODE_SESSION_ID"] = "traysess",
            };
            using MemoryStream stdout = new();
            using MemoryStream stderr = new();
            using StreamWriter engineError = new(stderr, new UTF8Encoding(false), 256, leaveOpen: true) { AutoFlush = true };
            using StreamWriter engineOutput = new(stdout, new UTF8Encoding(false), 256, leaveOpen: true) { AutoFlush = true };
            TextHookIo io = new(env, new OutputWriter(stdout), new OutputWriter(stderr));
            HookEngine engine = new([new SpellingHook(io)], engineError, engineOutput);
            var json = """{"hook_event_name":"PostToolUse","tool_name":"Write","tool_input":{"file_path":"src/a.ts","content":"colour\n"},"cwd":"/nowhere","session_id":"traysess"}""";

            var code = await engine.RunAsync("spelling", [], new MemoryStream(Encoding.UTF8.GetBytes(json)), TestContext.Current.CancellationToken);

            Assert.Equal(0, code);
            Assert.DoesNotContain("dg config is unreadable", Encoding.UTF8.GetString(stderr.ToArray()));
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }
}

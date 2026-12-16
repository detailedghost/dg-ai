using System.Text.Json;
using Dg.Daemon.Commands;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Commands.Job;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class AddLocalTests : IDisposable
{
    private readonly SourceRig _rig;
    private readonly string _work = Directory.CreateTempSubdirectory("dg-local-").FullName;

    public AddLocalTests()
    {
        Assert.SkipUnless(!OperatingSystem.IsWindows(), "needs POSIX modes");
        _rig = new SourceRig();
    }

    public void Dispose()
    {
        _rig.Dispose();
        Directory.Delete(_work, recursive: true);
    }

    private string Script(string name, bool executable = true)
    {
        var path = Path.Combine(_work, name);
        File.WriteAllText(path, "#!/bin/sh\nexit 0\n");
        File.SetUnixFileMode(path, executable ? (UnixFileMode)Convert.ToInt32("755", 8) : (UnixFileMode)Convert.ToInt32("644", 8));
        return path;
    }

    private string Folder(string name, string? packageJson)
    {
        var dir = Directory.CreateDirectory(Path.Combine(_work, name)).FullName;
        if (packageJson is not null)
            File.WriteAllText(Path.Combine(dir, "package.json"), packageJson);
        var run = Path.Combine(dir, "bin", "run");
        Directory.CreateDirectory(Path.GetDirectoryName(run)!);
        File.WriteAllText(run, "#!/bin/sh\nexit 0\n");
        File.SetUnixFileMode(run, (UnixFileMode)Convert.ToInt32("755", 8));
        return dir;
    }

    private const string Block = """{"name":"t","dg":{"jobs":{"bot":{"argv":["./bin/run"],"continuous":true}}}}""";

    [Fact]
    public async Task JobAdd_ExecutableFile_AddsAContinuousJobStoresAPathRecordAndPrintsTheBunLines()
    {
        var file = Script("tool");

        var exit = await _rig.RunAsync("job", "add", "--continuous", file);

        Assert.Equal(0, exit);
        Assert.Equal(
            $"added job \"tool\" from {file}\nnext: dg job enable tool\nafter you edit the script, no dg command is needed — a scheduled job uses the new text at its next run, a continuous job at its next start\n",
            _rig.Stdout
        );
        var record = JsonDocument.Parse(_rig.SourcesText).RootElement.GetProperty("tool");
        Assert.Equal("path", record.GetProperty("kind").GetString());
        Assert.Equal(file, record.GetProperty("path").GetString());
        var entry = JsonDocument.Parse(_rig.ConfigText).RootElement.GetProperty("jobs").GetProperty("tool");
        Assert.Equal([file], entry.GetProperty("argv").EnumerateArray().Select(item => item.GetString()));
        Assert.Equal(_work, entry.GetProperty("cwd").GetString());
    }

    [Fact]
    public async Task JobAdd_FileReachedThroughASymlink_StoresTheRealPathAndSaysSo()
    {
        var file = Script("tool");
        var link = Path.Combine(_work, "link");
        File.CreateSymbolicLink(link, file);

        var exit = await _rig.RunAsync("job", "add", "--continuous", link);

        Assert.Equal(0, exit);
        Assert.Contains($"stored real path {file}\n", _rig.Stdout);
    }

    [Fact]
    public async Task JobAdd_FileThatIsNotExecutableAndHasNoScriptExtension_RefusesWithTheBunText()
    {
        var file = Script("tool", executable: false);

        var exit = await _rig.RunAsync("job", "add", "--continuous", file);

        Assert.Equal(1, exit);
        Assert.Contains($"job add: {file} is not executable — run chmod +x, or use dg job add --name <name> --cwd <dir> <mode> -- <command>", _rig.Stderr);
    }

    [Fact]
    public async Task JobAdd_PathThatDoesNotExist_RefusesWithTheGivenPath()
    {
        var missing = Path.Combine(_work, "missing");

        var exit = await _rig.RunAsync("job", "add", "--continuous", missing);

        Assert.Equal(1, exit);
        Assert.Contains($"job add: no file or folder at {missing}", _rig.Stderr);
    }

    [Fact]
    public async Task JobAdd_FileWithTheCwdFlag_RefusesBecauseTheFolderOfTheFileIsTheWorkingDirectory()
    {
        var file = Script("tool");

        var exit = await _rig.RunAsync("job", "add", "--continuous", "--cwd", _work, file);

        Assert.Equal(1, exit);
        Assert.Contains("job add: the folder of the file is its working directory", _rig.Stderr);
    }

    [Fact]
    public async Task JobAdd_Folder_AddsTheDeclaredJobsAndAPathRecordWithTheDeclarationHash()
    {
        var dir = Folder("tool", Block);

        var exit = await _rig.RunAsync("job", "add", dir);

        Assert.Equal(0, exit);
        Assert.Contains($"source: tool\npath: {dir}\njob bot\n", _rig.Stdout);
        Assert.Contains($"added jobs from \"tool\" at {dir}: bot\nnext: dg job enable bot\n", _rig.Stdout);
        var record = JsonDocument.Parse(_rig.SourcesText).RootElement.GetProperty("tool");
        Assert.Equal(["bot"], record.GetProperty("jobs").EnumerateArray().Select(item => item.GetString()));
        Assert.True(record.TryGetProperty("declarationHash", out _));
    }

    [Fact]
    public async Task JobAdd_FolderWithABuild_RunsTheBuildWithInheritedStdioInsideTheFolder()
    {
        var dir = Folder("tool", """{"dg":{"jobs":{"bot":{"argv":["./bin/run"],"continuous":true}},"build":["./bin/run"]}}""");
        var processes = new PhaseProcesses(_rig.Processes, _rig.Registry);
        _rig.Processes = processes;

        var exit = await _rig.RunAsync("job", "add", dir);

        Assert.Equal(0, exit);
        var build = Assert.Single(processes.Builds);
        Assert.Equal(dir, build.Cwd);
        Assert.Equal(Dg.Core.Process.OutputMode.Inherit, build.Stdout);
    }

    [Fact]
    public async Task JobAdd_FolderWithNoPackageJson_RefusesWithTheNoBlockText()
    {
        var dir = Folder("tool", null);

        var exit = await _rig.RunAsync("job", "add", dir);

        Assert.Equal(1, exit);
        Assert.Contains($"job add: {dir} has no package.json with a \"dg\" key", _rig.Stderr);
    }

    [Fact]
    public async Task JobAdd_FolderWhosePackageJsonIsADirectory_RefusesWithTheNoBlockText()
    {
        var dir = Folder("tool", null);
        Directory.CreateDirectory(Path.Combine(dir, "package.json"));

        var exit = await _rig.RunAsync("job", "add", dir);

        Assert.Equal(1, exit);
        Assert.Contains($"job add: {dir} has no package.json with a \"dg\" key", _rig.Stderr);
    }

    [Fact]
    public async Task JobAdd_FolderWhosePackageJsonIsAFifo_RefusesWithoutBlocking()
    {
        var dir = Folder("tool", null);
        Assert.SkipUnless(Mkfifo(Path.Combine(dir, "package.json")), "needs mkfifo");

        var exit = await _rig.RunAsync("job", "add", dir).WaitAsync(TimeSpan.FromSeconds(20), TestContext.Current.CancellationToken);

        Assert.Equal(1, exit);
        Assert.Contains($"job add: {dir} has no package.json with a \"dg\" key", _rig.Stderr);
    }

    private static bool Mkfifo(string path)
    {
        using var process = System.Diagnostics.Process.Start("mkfifo", path);
        process.WaitForExit();
        return process.ExitCode == 0;
    }

    [Fact]
    public async Task JobAdd_FolderPackageJsonOver256KiB_RefusesWithTheBunText()
    {
        var dir = Folder("tool", "{\"dg\":{\"jobs\":{}},\"pad\":\"" + new string('x', 256 * 1024) + "\"}");

        var exit = await _rig.RunAsync("job", "add", dir);

        Assert.Equal(1, exit);
        Assert.Contains("job add: package.json is larger than 256 KiB", _rig.Stderr);
    }

    [Fact]
    public async Task JobAdd_FolderPackageJsonThatIsNotJson_RefusesWithTheBunText()
    {
        var dir = Folder("tool", "{not json");

        var exit = await _rig.RunAsync("job", "add", dir);

        Assert.Equal(1, exit);
        Assert.Contains("job add: package.json is not valid JSON", _rig.Stderr);
    }

    [Fact]
    public async Task JobAdd_FolderSourceThatIsAlreadyAdded_RefusesWithTheBunText()
    {
        var dir = Folder("tool", Block);
        Assert.Equal(0, await _rig.RunAsync("job", "add", dir));

        var exit = await _rig.RunAsync("job", "add", dir);

        Assert.Equal(1, exit);
        Assert.Contains($"job add: source \"tool\" is already added from {dir} — run dg job update bot", _rig.Stderr);
    }

    [Fact]
    public async Task SourceState_AfterAFolderAdd_MovesThroughOkChangedMissingAndInvalid()
    {
        var dir = Folder("tool", Block);
        Assert.Equal(0, await _rig.RunAsync("job", "add", dir));
        var host = _rig.Host;
        var record = (PathSourceRecord)JobSourceRecords.Named(host)["tool"];
        Assert.Equal("ok", JobSourceRecords.StateOf(host, "tool", record));

        File.WriteAllText(Path.Combine(dir, "package.json"), """{"name":"t","dg":{"jobs":{"bot":{"argv":["./bin/run"],"every":"5m"}}}}""");
        Assert.Equal("changed", JobSourceRecords.StateOf(host, "tool", record));

        File.WriteAllText(Path.Combine(dir, "package.json"), "{broken");
        Assert.Equal("invalid", JobSourceRecords.StateOf(host, "tool", record));

        Directory.Delete(dir, recursive: true);
        Assert.Equal("missing", JobSourceRecords.StateOf(host, "tool", record));
    }

    [Fact]
    public async Task JobUpdate_FolderWithAChangedBlock_RewritesTheEntryAndClearsSetupDone()
    {
        var dir = Folder("tool", """{"dg":{"jobs":{"bot":{"argv":["./bin/run"],"continuous":true,"credentials":["token"]}},"credentials":{"token":{"source":{"type":"aws-secretsmanager","secretId":"a","region":"r"}}}}}""");
        Assert.Equal(0, await _rig.RunAsync("job", "add", dir));
        UpdateSourceFixtures.MarkSetupDone(_rig, "tool", "bot");

        File.WriteAllText(
            Path.Combine(dir, "package.json"),
            """{"dg":{"jobs":{"bot":{"argv":["./bin/run"],"continuous":true,"credentials":["token"]}},"credentials":{"token":{"source":{"type":"aws-secretsmanager","secretId":"b","region":"r"}}}}}"""
        );

        var exit = await _rig.RunAsync("job", "update", "bot");

        Assert.Equal(0, exit);
        Assert.Contains($"updated source \"tool\" at {dir}\n", _rig.Stdout);
        Assert.Contains("next: dg job setup bot\n", _rig.Stdout);
        var record = JsonDocument.Parse(_rig.SourcesText).RootElement.GetProperty("tool");
        Assert.DoesNotContain("bot", record.GetProperty("setupDone").EnumerateArray().Select(item => item.GetString()));
    }

    [Fact]
    public async Task JobAdd_FolderWhoseSecondStatePathIsAFile_RemovesTheNewFirstStateFolderAndLeavesTheFile()
    {
        var dir = Folder("kit", """{"dg":{"jobs":{"a":{"argv":["./bin/run"],"continuous":true},"b":{"argv":["./bin/run"],"continuous":true}}}}""");
        var root = _rig.Lifecycle.Paths.JobStateRoot;
        Directory.CreateDirectory(root);
        var blocker = Path.Combine(root, "b");
        File.WriteAllText(blocker, "in the way");
        var config = _rig.ConfigText;

        var exit = await _rig.RunAsync("job", "add", dir);

        Assert.Equal(1, exit);
        Assert.Contains($"job add: {blocker} already exists and is not a folder — remove it, then run the command again", _rig.Stderr);
        Assert.False(Path.Exists(Path.Combine(root, "a")));
        Assert.Equal("in the way", File.ReadAllText(blocker));
        Assert.Equal(config, _rig.ConfigText);
        Assert.Equal("", _rig.SourcesText);
    }

    [Fact]
    public async Task JobUpdate_FolderRecordChangedAfterTheFirstRead_RefusesAndChangesNothing()
    {
        var dir = Folder("kit", """{"dg":{"jobs":{"a":{"argv":["./bin/run"],"continuous":true}},"requires":["sh"]}}""");
        Assert.Equal(0, await _rig.RunAsync("job", "add", dir));
        var registry = System.Text.Json.Nodes.JsonNode.Parse(_rig.SourcesText)!.AsObject();
        registry["kit"]!["jobs"] = new System.Text.Json.Nodes.JsonArray("a", "zz");
        var changed = registry.ToJsonString();
        var config = _rig.ConfigText;
        _rig.Lifecycle.EnvView = new OnRead(_rig.Lifecycle.Env, "PATH", () => File.WriteAllText(_rig.Lifecycle.Paths.JobSourcesPath, changed));
        _rig.Lifecycle.ClearOutput();

        var exit = await _rig.RunAsync("job", "update", "a");

        Assert.Equal(1, exit);
        Assert.Contains("job update: the source or the daemon config changed — nothing was changed", _rig.Stderr);
        Assert.Equal(config, _rig.ConfigText);
    }

    private sealed class OnRead(Dictionary<string, string?> inner, string name, Action read) : IReadOnlyDictionary<string, string?>
    {
        public string? this[string key] => TryGetValue(key, out var value) ? value : throw new KeyNotFoundException(key);

        public IEnumerable<string> Keys => inner.Keys;

        public IEnumerable<string?> Values => inner.Values;

        public int Count => inner.Count;

        public bool ContainsKey(string key) => inner.ContainsKey(key);

        public bool TryGetValue(string key, out string? value)
        {
            if (key == name)
                read();
            return inner.TryGetValue(key, out value);
        }

        public IEnumerator<KeyValuePair<string, string?>> GetEnumerator() => inner.GetEnumerator();

        System.Collections.IEnumerator System.Collections.IEnumerable.GetEnumerator() => GetEnumerator();
    }

    [Fact]
    public async Task JobAdd_FolderPluginTomlOver64KiB_RefusesWithTheSizeText()
    {
        var dir = Folder("tool", Block);
        File.WriteAllText(Path.Combine(dir, "plugin.toml"), new string('#', 65537));

        var exit = await _rig.RunAsync("job", "add", dir);

        Assert.Equal(1, exit);
        Assert.Contains("is larger than 64 KiB. Next: shrink plugin.toml.", _rig.Stderr);
        Assert.Equal("", _rig.SourcesText);
    }

    [Fact]
    public async Task JobAdd_FolderPluginTomlThatIsADirectory_RefusesAsNotARegularFile()
    {
        var dir = Folder("tool", Block);
        var manifest = Directory.CreateDirectory(Path.Combine(dir, "plugin.toml")).FullName;

        var exit = await _rig.RunAsync("job", "add", dir);

        Assert.Equal(1, exit);
        Assert.Contains($"{manifest} is not a regular file. Next: replace it with a regular plugin.toml.", _rig.Stderr);
        Assert.Equal("", _rig.SourcesText);
    }

    [Fact]
    public async Task JobAdd_StoreUnavailable_PositionalSourceRunsNativelyAndPlainCommandFormGivesNotNativeWithNoOutput()
    {
        _rig.StoreAvailable = false;
        var dir = Folder("tool", Block);

        var source = await _rig.RunAsync("job", "add", dir);
        var sourceOut = _rig.Stdout;
        var sourceErr = _rig.Stderr;
        var plain = await _rig.RunAsync("job", "add", "--name", "plain", "--continuous", "--", "/bin/true");

        Assert.Equal(0, source);
        Assert.StartsWith("source: tool\npath: ", sourceOut, StringComparison.Ordinal);
        Assert.Equal(Dg.Core.Abstractions.ExitCodes.NotNative, plain);
        Assert.Equal(sourceOut, _rig.Stdout);
        Assert.Equal(sourceErr, _rig.Stderr);
    }
}

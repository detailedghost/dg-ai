using System.Diagnostics;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Assets;

public sealed class AssetStagingTests
{
    private const string Orphan = AssetRig.Uuid;
    private const string SkipLine = "skipping the startup asset sweep: the pid file names another daemon, which may still own the staged directories";

    private static void MakeFifo(string path)
    {
        using var process = Process.Start("mkfifo", [path])!;
        process.WaitForExit();
        Assert.Equal(0, process.ExitCode);
    }

    private static bool Logged(AssetRig rig, string text) => rig.Run.LogLines().Any(line => line.Contains(text, StringComparison.Ordinal));

    [Fact]
    public async Task Upload_StagesTheEnvelopeAsIvTagCiphertextWithMode0600()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "mode bits are POSIX");
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();

        var id = await rig.UploadAsync(session, "picture.png", AssetRig.Png);

        var staged = await File.ReadAllBytesAsync(rig.StagedPath(session, id), TestContext.Current.CancellationToken);
        Assert.Equal(12 + 16 + AssetRig.Png.Length, staged.Length);
        Assert.False(staged.AsSpan(28).SequenceEqual(AssetRig.Png));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, AssetRig.ModeOf(rig.StagedPath(session, id)));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, AssetRig.ModeOf(Path.Combine(rig.DefaultRoot, session.Id)));
    }

    [Fact]
    public async Task Upload_KeepsThePlaintextAndFilenameOutOfTheDatabase()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var bytes = System.Text.Encoding.UTF8.GetBytes("plaintext-marker-of-an-asset-3f9a");

        await rig.UploadAsync(session, "secret-name-3f9a.png", bytes);

        foreach (var path in new[] { rig.DbPath, rig.DbPath + "-wal" }.Where(File.Exists))
        {
            var disk = await File.ReadAllBytesAsync(path, TestContext.Current.CancellationToken);
            Assert.True(disk.AsSpan().IndexOf(bytes) < 0, path);
            Assert.True(disk.AsSpan().IndexOf("secret-name-3f9a"u8) < 0, path);
        }
        using var db = RawDb.Open(rig.DbPath);
        Assert.Equal(1, RawDb.Count(db, "SELECT COUNT(*) FROM assets WHERE state = 'active' AND content_type = 'image/png'"));
    }

    [Fact]
    public async Task Upload_ThroughASymlinkedSessionDirectory_Answers500AndWritesNothingThroughTheLink()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symlinks need privileges on Windows");
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var target = Directory.CreateDirectory(Path.Combine(rig.Run.Root, "elsewhere")).FullName;
        Directory.CreateDirectory(rig.DefaultRoot);
        Directory.CreateSymbolicLink(Path.Combine(rig.DefaultRoot, session.Id), target);

        var reply = await rig.SendAsync("POST", "/assets", rig.Credentials(session, "picture.png"), AssetRig.Png);

        Assert.Equal(500, reply.Status);
        Assert.Equal("failed to register asset", reply.Text);
        Assert.Empty(Directory.GetFileSystemEntries(target));
    }

    [Fact]
    public async Task Get_OfASymlinkLeaf_IsRefusedAsUnsafe()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symlinks need privileges on Windows");
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var id = await rig.UploadAsync(session, "picture.png", AssetRig.Png);
        var outside = Path.Combine(rig.Run.Root, "outside.bin");
        await File.WriteAllBytesAsync(outside, new byte[64], TestContext.Current.CancellationToken);
        File.Delete(rig.StagedPath(session, id));
        File.CreateSymbolicLink(rig.StagedPath(session, id), outside);

        var reply = await rig.GetAsync(session, id);

        Assert.Equal(500, reply.Status);
        Assert.Equal("refused: asset path is unsafe", reply.Text);
    }

    [Fact]
    public async Task Get_OfAFifoLeaf_IsRefusedWithoutBlockingTheDaemon()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "mkfifo is POSIX");
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var id = await rig.UploadAsync(session, "picture.png", AssetRig.Png);
        File.Delete(rig.StagedPath(session, id));
        MakeFifo(rig.StagedPath(session, id));

        var reply = await rig.GetAsync(session, id).WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        var health = await rig.Run.GetAsync("/healthz").WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal(500, reply.Status);
        Assert.Equal("refused: asset path is unsafe", reply.Text);
        Assert.Contains("dg-daemon", health, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SessionClose_RemovesTheSessionAssetDirectoryAndLeavesTheRootAndItsSiblings()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var survivor = await rig.StartSessionAsync();
        await rig.UploadAsync(session, "picture.png", AssetRig.Png);
        var survivorId = await rig.UploadAsync(survivor, "picture.png", AssetRig.Png);
        var sentinel = Path.Combine(rig.DefaultRoot, "sentinel.txt");
        await File.WriteAllTextAsync(sentinel, "must survive every cleanup", TestContext.Current.CancellationToken);

        await rig.CloseSessionAsync(session);

        await AssetRig.WaitForAsync(() => !Directory.Exists(Path.Combine(rig.DefaultRoot, session.Id)), "the closed session directory to go");
        Assert.True(File.Exists(sentinel));
        Assert.True(File.Exists(rig.StagedPath(survivor, survivorId)));
        using var db = RawDb.Open(rig.DbPath);
        Assert.Equal(1, RawDb.Count(db, $"SELECT COUNT(*) FROM assets WHERE session_id = '{session.Id}' AND state = 'deleted' AND deleted_at IS NOT NULL"));
        Assert.Equal(1, RawDb.Count(db, $"SELECT COUNT(*) FROM assets WHERE session_id = '{survivor.Id}' AND state = 'active'"));
    }

    [Fact]
    public async Task StartSweep_RemovesEveryUuidShapedFolderAndKeepsEverythingElse()
    {
        var rig = AssetRig.Prepare();
        await using var _ = rig;
        var upper = Path.Combine(rig.DefaultRoot, Orphan.ToUpperInvariant());
        var lower = Path.Combine(rig.DefaultRoot, Orphan);
        var notASession = Path.Combine(rig.DefaultRoot, "definitely-not-a-uuid");
        var sentinel = Path.Combine(rig.DefaultRoot, "keep-me.txt");
        foreach (var dir in new[] { lower, upper, notASession })
        {
            Directory.CreateDirectory(dir);
            await File.WriteAllTextAsync(Path.Combine(dir, "leftover.bin"), "orphaned bytes", TestContext.Current.CancellationToken);
        }
        await File.WriteAllTextAsync(sentinel, "not a session directory", TestContext.Current.CancellationToken);

        await rig.BootAsync();

        await AssetRig.WaitForAsync(() => !Directory.Exists(lower) && !Directory.Exists(upper), "the orphan folders to be swept");
        Assert.True(File.Exists(Path.Combine(notASession, "leftover.bin")));
        Assert.True(File.Exists(sentinel));
    }

    [Fact]
    public async Task StartSweep_WhenThePidFileNamesAnotherPort_IsSkippedWithTheBunWarning()
    {
        var rig = AssetRig.Prepare();
        await using var _ = rig;
        var orphan = Path.Combine(rig.DefaultRoot, Orphan);
        Directory.CreateDirectory(orphan);
        Directory.CreateDirectory(rig.Paths.DaemonDir);
        await File.WriteAllTextAsync(
            rig.Paths.PidPath,
            """{"pid":1,"port":1,"instanceId":"00000000-0000-4000-8000-000000000000","versions":{"package":"1.0.0","protocol":1}}"""
        , TestContext.Current.CancellationToken);

        rig.Run.Start();
        await AssetRig.WaitForAsync(() => Logged(rig, SkipLine), "the skipped sweep warning");

        Assert.True(Directory.Exists(orphan));
    }

    [Fact]
    public async Task StartSweep_WhenARemovalFails_LogsTheFailureAndTheDaemonServes()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows() || Environment.UserName == "root", "needs POSIX permissions and a non-root user");
        var rig = AssetRig.Prepare();
        await using var _ = rig;
        var locked = Path.Combine(rig.DefaultRoot, Orphan, "locked");
        Directory.CreateDirectory(locked);
        await File.WriteAllTextAsync(Path.Combine(locked, "inner.bin"), "x", TestContext.Current.CancellationToken);
        AssetRig.SetMode(locked, UnixFileMode.None);
        try
        {
            await rig.BootAsync();
            await AssetRig.WaitForAsync(() => Logged(rig, "startup asset sweep failed"), "the sweep failure log");

            Assert.Contains("dg-daemon", await rig.Run.GetAsync("/healthz"), StringComparison.Ordinal);
        }
        finally
        {
            AssetRig.SetMode(locked, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
    }

    [Fact]
    public async Task ConfigSet_OfAssetDirectory_IsUsedByTheNextUploadWithNoRestart()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var parent = Directory.CreateDirectory(Path.Combine(rig.Run.Root, "assets-parent")).FullName;

        var set = await rig.ConfigAsync(session, "config-set", parent);
        var get = await rig.ConfigAsync(session, "config-get");
        var id = await rig.UploadAsync(session, "picture.png", AssetRig.Png);
        var got = await rig.GetAsync(session, id);

        Assert.False(set.TryGetProperty("error", out _), set.GetRawText());
        Assert.Equal(parent, set.GetProperty("value").GetString());
        Assert.Equal(parent, get.GetProperty("value").GetString());
        Assert.True(File.Exists(rig.StagedPath(session, id, Path.Combine(parent, "dg-assets"))));
        Assert.False(File.Exists(rig.StagedPath(session, id)));
        Assert.Equal(AssetRig.Png, got.Body);
    }

    [Fact]
    public async Task ConfigSet_OfARelativeOrMissingDirectory_AnswersAnErrorAndPersistsNothing()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();

        var relative = await rig.ConfigAsync(session, "config-set", "relative/assets");
        var missing = await rig.ConfigAsync(session, "config-set", Path.Combine(rig.Run.Root, "should-not-appear"));
        var get = await rig.ConfigAsync(session, "config-get");

        Assert.Contains("is not an absolute path", relative.GetProperty("error").GetString(), StringComparison.Ordinal);
        Assert.StartsWith("not a directory", missing.GetProperty("error").GetString(), StringComparison.Ordinal);
        Assert.False(Directory.Exists(Path.Combine(rig.Run.Root, "should-not-appear")));
        Assert.Equal(rig.Paths.AssetsDir, get.GetProperty("value").GetString());
    }

    [Fact]
    public async Task ConfigSet_OfAPathWithAnEmbeddedNullByteUnderARealWritableParent_RefusesAndKeepsTheConfigAndDirectory()
    {
        await using var rig = await AssetRig.StartAsync();
        var session = await rig.StartSessionAsync();
        var first = await rig.ConfigAsync(session, "config-get");
        var before = File.ReadAllText(rig.Paths.DaemonConfigPath);
        var parent = Path.Combine(rig.Run.Root, "writable-parent");
        Directory.CreateDirectory(parent);

        var answer = await rig.ConfigAsync(session, "config-set", parent + "\0suffix");
        var get = await rig.ConfigAsync(session, "config-get");

        Assert.StartsWith("not a directory", answer.GetProperty("error").GetString(), StringComparison.Ordinal);
        Assert.Equal(before, File.ReadAllText(rig.Paths.DaemonConfigPath));
        Assert.Equal(first.GetProperty("value").GetString(), get.GetProperty("value").GetString());
        Assert.Equal(rig.Paths.AssetsDir, get.GetProperty("value").GetString());
    }
}

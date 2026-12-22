#pragma warning disable xUnit1051
using Dg.Core.Files;

namespace Dg.Core.Tests.Files;

public sealed class InstallLockBunInteropTests : IDisposable
{
    private const string Script = """
        import { existsSync } from "node:fs";
        import { withInstallLock } from "__LOCK_MODULE__";
        const [root, marker, mode] = process.argv.slice(2);
        await withInstallLock(root, async () => {
          await Bun.write(marker, "ran");
          if (mode === "hold") {
            while (!existsSync(`${marker}.release`)) await Bun.sleep(20);
          }
        });
        """;

    private readonly string _dir = Directory.CreateTempSubdirectory("dg-install-lock-interop-").FullName;

    public void Dispose()
    {
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                Directory.Delete(_dir, recursive: true);
                return;
            }
            catch (IOException) when (attempt < 40)
            {
                Thread.Sleep(50);
            }
        }
    }

    private static string? FindBun()
    {
        var path = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (var dir in path.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            var candidate = Path.Combine(dir, OperatingSystem.IsWindows() ? "bun.exe" : "bun");
            if (File.Exists(candidate))
                return candidate;
        }
        var home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".bun", "bin", "bun");
        return File.Exists(home) ? home : null;
    }

    private static string RepoRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            if (File.Exists(Path.Combine(dir.FullName, "pkg", "common", "src", "node", "install-lock.ts")))
                return dir.FullName;
        }
        throw new InvalidOperationException("pkg/common/src/node/install-lock.ts not found above the test binary");
    }

    private System.Diagnostics.Process StartBun(string root, string marker, string mode)
    {
        var bun = FindBun();
        Assert.SkipWhen(bun is null, "bun is not installed");
        var module = Path.Combine(RepoRoot(), "pkg", "common", "src", "node", "install-lock.ts");
        var script = Path.Combine(_dir, $"lock-{mode}.ts");
        File.WriteAllText(script, Script.Replace("__LOCK_MODULE__", module.Replace('\\', '/'), StringComparison.Ordinal));
        var info = new System.Diagnostics.ProcessStartInfo(bun!) { UseShellExecute = false, WorkingDirectory = _dir };
        foreach (var arg in new[] { "run", script, root, marker, mode })
            info.ArgumentList.Add(arg);
        return System.Diagnostics.Process.Start(info)!;
    }

    [Fact]
    public async Task WithAsync_NativeHoldsTheLock_AWithInstallLockCallerInBunWaitsForTheRelease()
    {
        var root = Path.Combine(_dir, "root");
        var marker = Path.Combine(_dir, "bun-ran");
        var release = new TaskCompletionSource();
        var held = new TaskCompletionSource();
        var holder = InstallLock.WithAsync(
            root,
            async () =>
            {
                held.SetResult();
                await release.Task;
                return 0;
            }
        );
        await held.Task;
        var child = StartBun(root, marker, "once");
        try
        {
            await Task.Delay(800);
            Assert.False(File.Exists(marker));
            release.SetResult();
            await holder;

            await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(30));

            Assert.Equal(0, child.ExitCode);
            Assert.True(File.Exists(marker));
        }
        finally
        {
            if (!child.HasExited)
                child.Kill();
            child.Dispose();
        }
    }

    [Fact]
    public async Task WithAsync_BunHoldsTheLock_NativeWaitsForTheReleaseThenRuns()
    {
        var root = Path.Combine(_dir, "root");
        var marker = Path.Combine(_dir, "bun-held");
        var child = StartBun(root, marker, "hold");
        try
        {
            using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            while (!File.Exists(marker))
                await Task.Delay(20, limit.Token);
            var ran = false;
            var native = InstallLock
                .WithAsync(
                    root,
                    () =>
                    {
                        ran = true;
                        return ValueTask.FromResult(0);
                    },
                    new InstallLockOptions { Tries = 400, Wait = TimeSpan.FromMilliseconds(20) }
                )
                .AsTask();

            await Task.Delay(400);
            Assert.False(ran);
            File.WriteAllText($"{marker}.release", "");
            await native.WaitAsync(TimeSpan.FromSeconds(30));
            await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(30));

            Assert.True(ran);
        }
        finally
        {
            if (!child.HasExited)
                child.Kill();
            child.Dispose();
        }
    }
}

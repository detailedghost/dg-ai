using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Core.Credentials;
using Dg.Daemon.Tests.Rig;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Assets;

public sealed class AssetInteropTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(120);

    private static string? Bun() =>
        (Environment.GetEnvironmentVariable("PATH") ?? "")
            .Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries)
            .Select(dir => Path.Combine(dir, "bun"))
            .FirstOrDefault(File.Exists);

    private static async Task<JsonNode> RunBunAsync(string bun, AssetRig rig, params string[] arguments)
    {
        var script = RepoPaths.Combine("pkg", "dg-daemon", "__tests__", "native", "asset-interop-home.ts");
        var info = new ProcessStartInfo(bun) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true };
        List<string> all = ["run", script, arguments[0], rig.Run.Env["DG_HOME"]!, .. arguments.Skip(1)];
        foreach (var arg in all)
            info.ArgumentList.Add(arg);
        foreach (var (name, value) in rig.Run.Env)
        {
            if (value is not null)
                info.Environment[name] = value;
        }
        info.Environment["TMPDIR"] = Path.GetTempPath();
        using var process = Process.Start(info)!;
        var output = process.StandardOutput.ReadToEndAsync(TestContext.Current.CancellationToken);
        var error = process.StandardError.ReadToEndAsync(TestContext.Current.CancellationToken);
        await process.WaitForExitAsync(TestContext.Current.CancellationToken).WaitAsync(Limit, TestContext.Current.CancellationToken);
        Assert.True(process.ExitCode == 0, await error);
        return JsonNode.Parse(await output)!;
    }

    [Fact]
    public async Task Get_OfAnAssetThatBunStoredInTheHome_ReturnsItsBytesAndFilenameHeaders()
    {
        var bun = Bun();
        Assert.SkipWhen(bun is null, "bun is not on PATH");
        var rig = AssetRig.Prepare();
        await using var _ = rig;
        var seed = await RunBunAsync(bun!, rig, "write");
        SqliteConnection.ClearAllPools();
        Directory.CreateDirectory(rig.Paths.DaemonDir);
        await File.WriteAllTextAsync(
            rig.Paths.PidPath,
            """{"pid":1,"port":1,"instanceId":"00000000-0000-4000-8000-000000000000","versions":{"package":"1.0.0","protocol":1}}""",
            TestContext.Current.CancellationToken
        );
        await rig.BootAsync();
        var session = new AssetSession(seed["sessionId"]!.GetValue<string>(), new Secret(seed["token"]!.GetValue<string>()));

        var reply = await rig.RawAsync("GET", $"/assets/{seed["assetId"]!.GetValue<string>()}", rig.Credentials(session));

        Assert.Equal(200, reply.Status);
        Assert.Equal(Convert.FromBase64String(seed["bytes"]!.GetValue<string>()), reply.Body);
        Assert.Equal(seed["contentType"]!.GetValue<string>(), reply.Header("Content-Type"));
        Assert.Equal("inline", reply.Header("Content-Disposition"));
    }

    [Fact]
    public async Task Bun_ReadsAnAssetThatTheNativeDaemonStored()
    {
        var bun = Bun();
        Assert.SkipWhen(bun is null, "bun is not on PATH");
        var rig = AssetRig.Prepare();
        await using var _ = rig;
        await rig.BootAsync();
        var session = await rig.StartSessionAsync();
        var id = await rig.UploadAsync(session, "native picture.png", AssetRig.Png);
        await rig.Run.SignalAndWaitAsync();
        SqliteConnection.ClearAllPools();

        var read = await RunBunAsync(bun!, rig, "read", session.Id, id);

        Assert.Equal("native picture.png", read["row"]!["filename"]!.GetValue<string>());
        Assert.Equal("image/png", read["row"]!["contentType"]!.GetValue<string>());
        Assert.Equal("active", read["row"]!["state"]!.GetValue<string>());
        Assert.Equal(AssetRig.Png.Length, read["row"]!["byteLength"]!.GetValue<int>());
        Assert.Equal(AssetRig.Png, Convert.FromBase64String(read["bytes"]!.GetValue<string>()));
    }
}

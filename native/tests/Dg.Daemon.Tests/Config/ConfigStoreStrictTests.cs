using Dg.Core.Files;
using Dg.Core.Json;
using Dg.Daemon.Config;
using Dg.Daemon.Errors;

namespace Dg.Daemon.Tests.Config;

public sealed class ConfigStoreStrictTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-config-strict-").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private string ConfigPath => Path.Combine(_dir, "config.json");

    private string Seed(string body)
    {
        File.WriteAllText(ConfigPath, body);
        return ConfigPath;
    }

    private static IReadOnlyDictionary<string, JsValue?> Patch(string name, string? valueJson) =>
        new Dictionary<string, JsValue?> { [name] = valueJson is null ? null : JsJson.Parse(System.Text.Encoding.UTF8.GetBytes(valueJson)) };

    [Fact]
    public void ReadStrict_AbsentFile_IsAnEmptyObject()
    {
        var config = ConfigStore.ReadStrict(ConfigPath);

        Assert.Equal(JsKind.Object, config.Kind);
        Assert.Empty(config.Properties);
    }

    [Fact]
    public void ReadStrict_ObjectFile_GivesTheParsedObject()
    {
        var config = ConfigStore.ReadStrict(Seed("""{"a":1,"b":{"c":2}}"""));

        Assert.Equal(1, config.At("a").AsNumber());
        Assert.Equal(2, config.At("b").At("c").AsNumber());
    }

    [Theory]
    [InlineData("{\"a\":")]
    [InlineData("[]")]
    public void ReadStrict_BrokenFile_ThrowsAnErrorThatNamesThePath(string body)
    {
        var path = Seed(body);

        var failure = Assert.Throws<DaemonCliException>(() => ConfigStore.ReadStrict(path));

        Assert.StartsWith($"{path}: ", failure.Message, StringComparison.Ordinal);
        Assert.True(
            failure.Message == $"{path}: top level must be an object" || failure.Message.StartsWith($"{path}: not valid JSON (", StringComparison.Ordinal),
            failure.Message
        );
    }

    [Fact]
    public void ReadStrict_BrokenFile_LeavesTheBytesAlone()
    {
        var path = Seed("{\"a\":");

        Assert.ThrowsAny<Exception>(() => ConfigStore.ReadStrict(path));

        Assert.Equal("{\"a\":", File.ReadAllText(path));
    }

    [Fact]
    public void Write_NewFile_CreatesTheConfigWithTheKey()
    {
        ConfigStore.Write(ConfigPath, Patch("pinnedOrigin", "\"chrome-extension://x\""));

        Assert.Equal("chrome-extension://x", ConfigStore.ReadStrict(ConfigPath).At("pinnedOrigin").AsString());
    }

    [Fact]
    public void Write_ExistingFile_MergesTheKeyAndKeepsTheRest()
    {
        Seed("""{"jobs":{"svc":{"argv":["/bin/x"]}},"keep":1}""");

        ConfigStore.Write(ConfigPath, Patch("pinnedOrigin", "\"o\""));

        var config = ConfigStore.ReadStrict(ConfigPath);
        Assert.Equal("o", config.At("pinnedOrigin").AsString());
        Assert.Equal(1, config.At("keep").AsNumber());
        Assert.Equal("/bin/x", config.At("jobs").At("svc").At("argv").Items[0].AsString());
    }

    [Fact]
    public void Write_NullValue_DeletesTheKey()
    {
        Seed("""{"pinnedOrigin":"o","keep":1}""");

        ConfigStore.Write(ConfigPath, Patch("pinnedOrigin", null));

        var config = ConfigStore.ReadStrict(ConfigPath);
        Assert.False(config.TryGetProperty("pinnedOrigin", out _));
        Assert.Equal(1, config.At("keep").AsNumber());
    }

    [Fact]
    public void Write_Output_IsTwoSpaceIndentedJsonLikeBun()
    {
        Seed("""{"a":1}""");

        ConfigStore.Write(ConfigPath, Patch("b", "2"));

        Assert.Equal("{\n  \"a\": 1,\n  \"b\": 2\n}", File.ReadAllText(ConfigPath));
    }

    private static Task HoldLock(string dir, ManualResetEventSlim held, ManualResetEventSlim release, int holdSeconds, Action? whileHeld, CancellationToken ct) =>
        Task.Run(
            () =>
                InstallLock.With(
                    dir,
                    () =>
                    {
                        held.Set();
                        release.Wait(TimeSpan.FromSeconds(holdSeconds), ct);
                        whileHeld?.Invoke();
                        return 0;
                    }
                ),
            ct
        );

    [Fact]
    public async Task Write_LockHeldBrieflyByAnotherWriter_WaitsAndKeepsBothWrites()
    {
        var ct = TestContext.Current.CancellationToken;
        Seed("{}");
        using var held = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        var holder = HoldLock(_dir, held, release, 10, () => File.WriteAllText(ConfigPath, """{"jobs":{"svc":{"cwd":"/srv"}}}"""), ct);
        Assert.True(held.Wait(TimeSpan.FromSeconds(10), ct));
        new Thread(() =>
        {
            Thread.Sleep(300);
            release.Set();
        })
        {
            IsBackground = true,
        }.Start();
        var started = System.Diagnostics.Stopwatch.StartNew();

        ConfigStore.Write(ConfigPath, Patch("pinnedOrigin", "\"o\""));

        await holder;
        Assert.True(started.ElapsedMilliseconds >= 150, $"waited {started.ElapsedMilliseconds} ms");
        var config = ConfigStore.ReadStrict(ConfigPath);
        Assert.Equal("o", config.At("pinnedOrigin").AsString());
        Assert.Equal("/srv", config.At("jobs").At("svc").At("cwd").AsString());
    }

    [Fact]
    public async Task Write_LockStaysHeld_ThrowsInsteadOfSkippingTheWrite()
    {
        var ct = TestContext.Current.CancellationToken;
        Seed("{}");
        using var held = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        var holder = HoldLock(_dir, held, release, 30, null, ct);
        Assert.True(held.Wait(TimeSpan.FromSeconds(10), ct));

        var failure = Record.Exception(() => ConfigStore.Write(ConfigPath, Patch("a", "1")));
        release.Set();
        await holder;

        Assert.NotNull(failure);
        Assert.Contains("is held", failure.Message, StringComparison.Ordinal);
        Assert.Equal("{}", File.ReadAllText(ConfigPath));
    }
}

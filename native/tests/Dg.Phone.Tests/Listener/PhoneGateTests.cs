using Dg.Phone.Listener;

namespace Dg.Phone.Tests.Listener;

public sealed class PhoneGateTests : IDisposable
{
    private readonly string _home = Directory.CreateTempSubdirectory("dg-phone-gate-").FullName;

    public void Dispose() => Directory.Delete(_home, recursive: true);

    [Fact]
    public void IsNative_NoEnvNoConfigFile_IsTrue()
    {
        Assert.True(PhoneGate.IsNative(Env()));
    }

    [Fact]
    public void IsNative_EnvZeroWithNativeTrueConfig_IsFalse()
    {
        WriteConfig("[phone]\nnative = true\n");

        Assert.False(PhoneGate.IsNative(Env(("DG_PHONE_NATIVE", "0"))));
    }

    [Fact]
    public void IsNative_EnvZeroWithBrokenConfig_IsFalse()
    {
        WriteConfig("[phone\n");

        Assert.False(PhoneGate.IsNative(Env(("DG_PHONE_NATIVE", "0"))));
    }

    [Fact]
    public void IsNative_EnvOneWithNativeFalseConfig_IsTrue()
    {
        WriteConfig("[phone]\nnative = false\n");

        Assert.True(PhoneGate.IsNative(Env(("DG_PHONE_NATIVE", "1"))));
    }

    [Fact]
    public void IsNative_ConfigNativeFalse_IsFalse()
    {
        WriteConfig("[phone]\nnative = false\n");

        Assert.False(PhoneGate.IsNative(Env()));
    }

    [Fact]
    public void IsNative_ConfigNativeTrueWithOtherSections_IsTrue()
    {
        WriteConfig("[phone]\nnative = true\n\n[front]\nenabled = true\n");

        Assert.True(PhoneGate.IsNative(Env()));
    }

    [Theory]
    [InlineData("maybe")]
    [InlineData("")]
    [InlineData("false")]
    public void IsNative_EnvOtherThanZeroOrOne_FollowsTheConfig(string value)
    {
        WriteConfig("[phone]\nnative = false\n");

        Assert.False(PhoneGate.IsNative(Env(("DG_PHONE_NATIVE", value))));
    }

    [Theory]
    [InlineData("[phone\nnative = false\n")]
    [InlineData("[phone]\nnative = \"no\"\n")]
    [InlineData("[nope]\nx = 1\n")]
    public void IsNative_ConfigDoesNotLoad_IsFalse(string config)
    {
        WriteConfig(config);

        Assert.False(PhoneGate.IsNative(Env()));
    }

    [Fact]
    public void IsNative_PathsEscapeTheFence_IsFalse()
    {
        var env = Env(("DG_PATH_FENCE", Path.Combine(_home, "inside")));

        Assert.False(PhoneGate.IsNative(env));
    }

    private Dictionary<string, string?> Env(params (string Key, string Value)[] extra)
    {
        Dictionary<string, string?> env = new(StringComparer.Ordinal)
        {
            ["DG_HOME"] = _home,
            ["DG_PATH_FENCE"] = _home,
            ["HOME"] = _home,
        };
        foreach (var (key, value) in extra)
            env[key] = value;
        return env;
    }

    private void WriteConfig(string text)
    {
        var file = Path.Combine(_home, "config", "config.toml");
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        File.WriteAllText(file, text);
    }
}

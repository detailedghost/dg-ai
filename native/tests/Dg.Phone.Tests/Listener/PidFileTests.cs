using System.Runtime.Versioning;
using System.Text.Json;
using Dg.Core.Paths;
using Dg.Phone.Listener;

namespace Dg.Phone.Tests.Listener;

public sealed class PidFileTests : IDisposable
{
    private const string File = "listener/pid.json";

    private readonly string _root = Directory.CreateTempSubdirectory("dg-phone-pid-").FullName;

    public static TheoryData<string> RecordNames => PhoneFixtures.RowNames(File, "records");

    public static TheoryData<string> FingerprintNames =>
        PhoneFixtures.RowNames(File, "fingerprints");

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private DgPaths Paths() => PidTestPaths.In(_root);

    private static string[] Strings(JsonElement array) =>
        [.. array.EnumerateArray().Select(item => item.GetString()!)];

    private static KeyPub[] Keys(JsonElement array) =>
        [.. array.EnumerateArray().Select(key => new KeyPub(key.Text("id"), key.Text("pub")))];

    private static PidRecord Build(JsonElement row, string version)
    {
        var hook = row.GetProperty("hook");
        var hasHook = hook.ValueKind == JsonValueKind.Object;
        return PidFile.Build(
            row.GetProperty("pid").GetInt32(),
            row.GetProperty("since").GetInt64(),
            hasHook ? Strings(hook.GetProperty("argv")) : null,
            hasHook ? hook.GetProperty("timeoutMs").GetInt64() : 0,
            Strings(row.GetProperty("relays")),
            Keys(row.GetProperty("keys")),
            version
        );
    }

    private static string Placeholder()
    {
        using var document = PhoneFixtures.Load(File);
        return document.RootElement.Text("versionPlaceholder");
    }

    [Theory]
    [MemberData(nameof(RecordNames))]
    public void Render_FixtureInput_ProducesTheBytesTheBunListenerWrites(string name)
    {
        var row = PhoneFixtures.Row(File, "records", name);

        var text = PidFile.Render(Build(row, Placeholder()));

        Assert.Equal(row.Text("json"), text);
    }

    [Theory]
    [MemberData(nameof(RecordNames))]
    public void Render_FixtureInput_ParsesBackToTheSameFieldsWithTheRealVersion(string name)
    {
        var row = PhoneFixtures.Row(File, "records", name);

        using var document = JsonDocument.Parse(PidFile.Render(Build(row, "9.9.9")));
        var root = document.RootElement;

        Assert.Equal("9.9.9", root.Text("version"));
        Assert.Equal(row.GetProperty("pid").GetInt32(), root.GetProperty("pid").GetInt32());
        Assert.Equal(row.GetProperty("since").GetInt64(), root.GetProperty("since").GetInt64());
        Assert.Equal(Strings(row.GetProperty("relays")), Strings(root.GetProperty("relays")));
    }

    [Theory]
    [MemberData(nameof(FingerprintNames))]
    public void Fingerprint_FixtureKeys_MatchesTheBunKeyFingerprint(string name)
    {
        var row = PhoneFixtures.Row(File, "fingerprints", name);

        Assert.Equal(row.Text("fingerprint"), PidFile.Fingerprint(Keys(row.GetProperty("keys"))));
    }

    [Fact]
    public void Build_KeysInAnyOrder_ListsKeyPubsSortedByOrdinalId()
    {
        var record = PidFile.Build(
            1,
            2,
            null,
            0,
            [],
            [new KeyPub("work", "b"), new KeyPub("Zed", "c"), new KeyPub("default", "a")],
            "1"
        );

        Assert.Equal(["Zed", "default", "work"], record.KeyPubs.Select(key => key.Id));
    }

    [Fact]
    public void Write_Record_PutsTheJsonInTheLockedPhoneRootWithoutTempFiles()
    {
        var paths = Paths();
        var record = PidFile.Build(4242, 1_800_000_000, null, 0, ["wss://a"], [], "1.2.3");

        PidFile.Write(paths, record);
        PidFile.Write(paths, record with { Pid = 4243 });

        Assert.Equal(
            PidFile.Render(record with { Pid = 4243 }),
            System.IO.File.ReadAllText(PidFile.PathIn(paths))
        );
        Assert.Equal(
            ["listener.pid"],
            Directory.GetFiles(paths.PhoneRoot).Select(Path.GetFileName)
        );
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void Write_MissingPhoneRoot_CreatesItPrivate()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        var paths = Paths();

        PidFile.Write(paths, PidFile.Build(1, 2, null, 0, [], [], "1"));

        Assert.Equal(
            UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute,
            System.IO.File.GetUnixFileMode(paths.PhoneRoot)
        );
    }

    [Fact]
    public void Remove_WrittenFile_DeletesItAndToleratesAMissingOne()
    {
        var paths = Paths();
        PidFile.Write(paths, PidFile.Build(1, 2, null, 0, [], [], "1"));

        PidFile.Remove(paths);
        PidFile.Remove(paths);

        Assert.False(System.IO.File.Exists(PidFile.PathIn(paths)));
    }

    [Fact]
    public void Remove_PhoneRootThatNeverExisted_Succeeds()
    {
        PidFile.Remove(Paths());
    }
}

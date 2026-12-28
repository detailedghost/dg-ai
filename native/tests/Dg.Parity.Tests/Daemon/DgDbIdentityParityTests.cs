using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Core.Paths;
using Dg.Daemon.Crypto;
using Dg.Daemon.DgDb;
using Dg.Parity.Tests.Harness;

namespace Dg.Parity.Tests.Daemon;

[SupportedOSPlatform("linux")]
[SupportedOSPlatform("macos")]
public sealed class DgDbIdentityParityTests : IDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(60);
    private static readonly string Pq = "AGE-SECRET-KEY-PQ-" + "1" + new string('Q', 40);
    private static readonly string Classic = "AGE-SECRET-KEY-" + "1" + new string('Q', 40);
    private static readonly UnixFileMode OwnerOnly = UnixFileMode.UserRead | UnixFileMode.UserWrite;

    private readonly string _root = Directory.CreateTempSubdirectory("dg-identity-parity-").FullName;
    private readonly List<CaseSpec> _cases = [];

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private sealed record CaseSpec(string Name, string Mode, string StateDir, string? Path, string? Value, string? KeySource = null);

    private string Folder(string name)
    {
        var dir = Path.Combine(_root, name);
        Directory.CreateDirectory(dir);
        return dir;
    }

    private string File8(string name, byte[] bytes, UnixFileMode? mode = null)
    {
        var path = Path.Combine(Folder(name), "identity.key");
        File.WriteAllBytes(path, bytes);
        File.SetUnixFileMode(path, mode ?? OwnerOnly);
        return path;
    }

    private void Env(string name, byte[] bytes, UnixFileMode? mode = null) =>
        _cases.Add(new CaseSpec(name, "env", Folder(name + "-state"), File8(name, bytes, mode), null));

    private void Env(string name, string text, UnixFileMode? mode = null) => Env(name, Encoding.UTF8.GetBytes(text), mode);

    private void EnvPath(string name, string path) => _cases.Add(new CaseSpec(name, "env", Folder(name + "-state"), path, null));

    private void State(string name, string stateDir) => _cases.Add(new CaseSpec(name, "state", stateDir, null, null));

    private void Keychain(string name, string value) => _cases.Add(new CaseSpec(name, "keychain", Folder(name + "-state"), null, value));

    private void KeychainWithFileSource(string name, bool marked)
    {
        var state = Folder(name + "-state");
        if (marked)
            File.WriteAllText(Path.Combine(state, "identity.in-keychain"), "marked\n");
        _cases.Add(new CaseSpec(name, "keychain", state, null, B64(Pq), "file"));
    }

    private static string B64(string text) => Convert.ToBase64String(Encoding.UTF8.GetBytes(text));

    private void Build()
    {
        Env("ok-plain", $"# created: now\n# public key: x\n{Pq}\n");
        Env("ok-crlf", $"{Pq}\r\n");
        Env("ok-bom-prefix", $"\uFEFF{Pq}\n");
        Env("ok-bom-trailing", $"{Pq}\uFEFF\n");
        Env("nel-trailing", $"{Pq}\u0085\n");
        Env("nel-leading", $"\u0085{Pq}\n");
        Env("nbsp-leading", $"\u00A0{Pq}\n");
        Env("line-separator-trailing", $"{Pq}\u2028\n");
        Env("unit-separator-trailing", $"{Pq}\u001F\n");
        Env("file-separator-leading", $"\u001C{Pq}\n");
        Env("mongolian-trailing", $"{Pq}\u180E\n");
        Env("zero-width-trailing", $"{Pq}\u200B\n");
        Env("ideographic-trailing", $"{Pq}\u3000\n");
        Env("vertical-tab-trailing", $"{Pq}\v\n");
        Env("plugin-first", $"AGE-PLUGIN-x-1ABCDEF\n{Pq}\n");
        Env("plugin-bom", $"\uFEFFAGE-PLUGIN-x-1ABCDEF\n{Pq}\n");
        Env("plugin-nel", $"\u0085AGE-PLUGIN-x-1ABCDEF\n{Pq}\n");
        Env("classic", $"{Classic}\n");
        Env("lowercase", $"{Pq.ToLowerInvariant()}\n");
        Env("short-19", "AGE-SECRET-KEY-PQ-1" + new string('Q', 19) + "\n");
        Env("exact-20", "AGE-SECRET-KEY-PQ-1" + new string('Q', 20) + "\n");
        Env("trailing-text", $"{Pq} # note\n");
        Env("empty", "");
        Env("comments-only", "# one\n# two\n");
        Env("classic-then-pq", $"{Classic}\n{Pq}\n");
        Env("pq-then-classic", $"{Pq}\n{Classic}\n");
        Env("invalid-utf8", [.. new byte[] { 0xFF, 0x0A }, .. Encoding.UTF8.GetBytes(Pq + "\n")]);
        Env("exactly-64-kib", Pq + "\n" + new string('#', 65536 - Pq.Length - 2) + "\n");
        Env("over-64-kib", Pq + "\n" + new string('#', 65536 - Pq.Length - 1) + "\n");
        Env("huge", Pq + "\n" + new string('#', 200_000) + "\n");
        Env("mode-644", $"{Pq}\n", (UnixFileMode)0b110_100_100);
        Env("mode-640", $"{Pq}\n", (UnixFileMode)0b110_100_000);
        Env("mode-400", $"{Pq}\n", UnixFileMode.UserRead);
        Env("mode-700", $"{Pq}\n", UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        Env("mode-000", $"{Pq}\n", UnixFileMode.None);

        var real = File8("link-target", Encoding.UTF8.GetBytes(Pq + "\n"));
        var link = Path.Combine(Folder("link-ok"), "identity.key");
        File.CreateSymbolicLink(link, real);
        EnvPath("symlink-ok", link);
        var dangling = Path.Combine(Folder("link-dangling"), "identity.key");
        File.CreateSymbolicLink(dangling, Path.Combine(_root, "nowhere"));
        EnvPath("symlink-dangling", dangling);
        EnvPath("missing", Path.Combine(Folder("missing-dir"), "nothing.key"));
        EnvPath("directory", Folder("a-directory"));
        var fifo = Path.Combine(Folder("a-fifo"), "identity.key");
        using (var mkfifo = Process.Start("mkfifo", fifo)!)
            mkfifo.WaitForExit();
        EnvPath("fifo", fifo);
        var plain = File8("plain-file", Encoding.UTF8.GetBytes("x"));
        EnvPath("enotdir", Path.Combine(plain, "identity.key"));

        var good = Folder("state-good");
        File.WriteAllText(Path.Combine(good, "identity.agekey"), Pq + "\n");
        File.SetUnixFileMode(Path.Combine(good, "identity.agekey"), OwnerOnly);
        State("state-ok", good);
        State("state-absent", Folder("state-empty"));
        State("state-enotdir", plain);
        var loose = Folder("state-loose");
        File.WriteAllText(Path.Combine(loose, "identity.agekey"), Pq + "\n");
        File.SetUnixFileMode(Path.Combine(loose, "identity.agekey"), (UnixFileMode)0b110_100_100);
        State("state-mode-644", loose);

        Keychain("kc-padded", B64(Pq));
        Keychain("kc-unpadded", B64(Pq).TrimEnd('='));
        Keychain("kc-newline-inside", B64(Pq).Insert(8, "\n"));
        Keychain("kc-spaces", $"  {B64(Pq)[..10]} {B64(Pq)[10..]}  ");
        Keychain("kc-crlf-trailing", B64(Pq) + "\r\n");
        Keychain("kc-garbage", "!!!!");
        Keychain("kc-empty", "");
        Keychain("kc-classic", B64(Classic));
        Keychain("kc-bom", B64("\uFEFF" + Pq));
        Keychain("kc-newline-content", B64(Pq + "\n"));
        Keychain("kc-nel-content", B64(Pq + "\u0085"));
        Keychain("kc-with-comment", B64("# created\n" + Pq + "\n"));
        Keychain("kc-text-not-base64", Pq);
        var urlSafe = UrlSafeIdentity();
        Keychain("kc-url-safe", B64(urlSafe).Replace('+', '-').Replace('/', '_'));
        Keychain("kc-standard-alphabet", B64(urlSafe));
        KeychainWithFileSource("kc-file-source-with-mark", marked: true);
        KeychainWithFileSource("kc-file-source-no-mark", marked: false);
    }

    private static string UrlSafeIdentity()
    {
        foreach (var filler in "ACDEFGHJKLMNPQRSTUVWXYZ")
        {
            var line = "AGE-SECRET-KEY-PQ-" + "1" + new string(filler, 40);
            var encoded = B64(line);
            if (encoded.Contains('+') || encoded.Contains('/'))
                return line;
        }
        return "AGE-SECRET-KEY-PQ-" + "1" + string.Concat(Enumerable.Repeat("QJ", 20));
    }

    private sealed class ValueKeychain(string value) : IKeychainBackend
    {
        public string? SourceLabel => "cases";

        public KeychainLookup Lookup() => KeychainLookup.Found(value);

        public StoreOutcome Store(string keyBase64) => StoreOutcome.Unreachable;

        public RemoveOutcome Remove() => RemoveOutcome.Unreachable;
    }

    private sealed class NoKeychain : IKeychainBackend
    {
        public string? SourceLabel => null;

        public KeychainLookup Lookup() => KeychainLookup.Absent;

        public StoreOutcome Store(string keyBase64) => StoreOutcome.Unreachable;

        public RemoveOutcome Remove() => RemoveOutcome.Unreachable;
    }

    private static string Normalize(string text, CaseSpec spec) =>
        text.Replace(spec.Path ?? Path.Combine(spec.StateDir, "identity.agekey"), "{file}", StringComparison.Ordinal);

    private static (bool Ok, string Text) CSharp(CaseSpec spec)
    {
        var env = new Dictionary<string, string?>(StringComparer.Ordinal) { ["PATH"] = "/usr/bin:/bin" };
        if (spec.Mode == "env")
            env["DG_AGE_IDENTITY"] = spec.Path;
        if (spec.KeySource is not null)
            env["DG_KEY_SOURCE"] = spec.KeySource;
        var seams = new KeychainSeams(DgPlatform.Linux, env, "/nonexistent-home")
        {
            BackendFor = _ => spec.Mode == "keychain" ? new ValueKeychain(spec.Value!) : new NoKeychain(),
        };
        try
        {
            var read = new AgeIdentityReader(spec.StateDir, seams).Read();
            return read is null ? (false, "none") : (true, read.Value.Reveal());
        }
        catch (AgeIdentityException error)
        {
            return (false, Normalize(error.Message, spec));
        }
    }

    private static Dictionary<string, (bool Ok, string Text)> TypeScript(string file)
    {
        var info = new ProcessStartInfo(FrontDoorHost.Shared.Bun) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true };
        info.ArgumentList.Add(Path.Combine(FrontDoorHost.Shared.RepoRoot, "pkg", "dg-daemon", "__tests__", "native", "credentials-identity-cases.ts"));
        info.ArgumentList.Add(file);
        info.Environment["PATH"] = Environment.GetEnvironmentVariable("PATH");
        info.Environment["HOME"] = Path.GetDirectoryName(file);
        using var process = Process.Start(info)!;
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        Assert.True(process.WaitForExit(Limit), "the Bun identity cases did not finish");
        Assert.True(process.ExitCode == 0, stderr.Result);
        using var json = JsonDocument.Parse(stdout.Result);
        var result = new Dictionary<string, (bool, string)>(StringComparer.Ordinal);
        foreach (var entry in json.RootElement.EnumerateObject())
        {
            var ok = entry.Value.GetProperty("ok").GetBoolean();
            result[entry.Name] = (ok, ok ? entry.Value.GetProperty("identity").GetString()! : entry.Value.GetProperty("error").GetString()!);
        }
        return result;
    }

    [Fact]
    public void Read_EveryCaseOfTheTable_GivesTheSameIdentityOrTheSameTextInBothRuntimes()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "file modes, FIFOs and symlinks are POSIX");
        Build();
        var file = Path.Combine(_root, "cases.json");
        File.WriteAllText(
            file,
            new JsonArray(
                [
                    .. _cases.Select(spec =>
                        (JsonNode?)new JsonObject
                        {
                            ["name"] = spec.Name,
                            ["mode"] = spec.Mode,
                            ["stateDir"] = spec.StateDir,
                            ["path"] = spec.Path,
                            ["value"] = spec.Value,
                            ["keySource"] = spec.KeySource,
                        }
                    ),
                ]
            ).ToJsonString()
        );

        var bun = TypeScript(file);

        var differences = new List<string>();
        foreach (var spec in _cases)
        {
            var native = CSharp(spec);
            var (ok, text) = bun[spec.Name];
            var expected = ok ? text : Normalize(text, spec);
            if (native.Ok != ok || native.Text != expected)
                differences.Add($"{spec.Name}: ts={(ok ? "ok" : "error")} [{expected}] cs={(native.Ok ? "ok" : "error")} [{native.Text}]");
        }

        Assert.True(differences.Count == 0, string.Join("\n", differences));
    }
}

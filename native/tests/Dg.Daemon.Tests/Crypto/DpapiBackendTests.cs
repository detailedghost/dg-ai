using Dg.Core.Paths;
using Dg.Core.Process;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.Crypto;

public sealed class DpapiBackendTests : IDisposable
{
    private const string Key = "ERERERERERERERERERERERERERERERERERERERER";

    private static readonly IReadOnlyDictionary<string, string?> NoEnv = new Dictionary<string, string?>();

    private readonly string _root = Directory.CreateTempSubdirectory("dg-dpapi-").FullName;

    private string KeyPath => Path.Combine(_root, "key.dpapi");

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private static string BunBackendsImport =>
        RepoPaths.Combine("pkg", "dg-daemon", "src", "crypto", "keychain-backends.ts").Replace('\\', '/');

    private CaptureResult RunBun(string body, string key)
    {
        var script = Path.Combine(_root, "dpapi.ts");
        File.WriteAllText(
            script,
            $"import {{ dpapiBackend }} from \"{BunBackendsImport}\";\n"
                + $"const backend = dpapiBackend(process.env.DG_DPAPI_PATH as string);\n{body}\n"
        );
        var environment = new Dictionary<string, string?>(StringComparer.Ordinal);
        foreach (System.Collections.DictionaryEntry entry in Environment.GetEnvironmentVariables())
            environment[(string)entry.Key] = (string?)entry.Value;
        environment.Remove("NODE_ENV");
        environment["DG_DPAPI_PATH"] = KeyPath;
        environment["DG_DPAPI_KEY"] = key;
        return ProcessLauncher.Capture(new ProcessStart("bun", ["run", script]) { Environment = environment }, TimeSpan.FromSeconds(180));
    }

    private static string Describe(string label, CaptureResult result) =>
        $"{label}: status {result.Status}, timed out {result.TimedOut}, stdout [{System.Text.Encoding.UTF8.GetString(result.Stdout.Span)}], stderr [{System.Text.Encoding.UTF8.GetString(result.Stderr.Span)}]";

    private static string Probe(string label, ProcessStart start)
    {
        var started = System.Diagnostics.Stopwatch.GetTimestamp();
        var result = ProcessLauncher.Capture(start, TimeSpan.FromSeconds(60));
        return $"{Describe(label, result)}, took {System.Diagnostics.Stopwatch.GetElapsedTime(started).TotalMilliseconds:F0} ms";
    }

    private static string Probes() =>
        string.Join(
            "\n",
            Probe("bun -e", new ProcessStart("bun", ["-e", "process.stdout.write('ok')"])),
            Probe("powershell", new ProcessStart("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Add-Type -AssemblyName System.Security; 'ok'"]) { Stdin = StdinMode.Null })
        );

    [Fact]
    public void StoreThenLookup_OnWindows_RoundTripsTheKeyThroughCryptProtectData()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "CI-pending: DPAPI needs a Windows runner");
        var backend = new DpapiBackend(KeyPath, NoEnv);

        Assert.Equal(StoreOutcome.Stored, backend.Store(Key));
        var lookup = backend.Lookup();

        Assert.Equal(KeychainStatus.Found, lookup.Status);
        Assert.Equal(Key, lookup.Key!.Reveal());
        Assert.DoesNotContain(Key, System.Text.Encoding.UTF8.GetString(File.ReadAllBytes(KeyPath)), StringComparison.Ordinal);
    }

    [Fact]
    public void Lookup_OnWindowsMissingFile_ReportsAbsent()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "CI-pending: DPAPI needs a Windows runner");

        Assert.Equal(KeychainStatus.Absent, new DpapiBackend(KeyPath, NoEnv).Lookup().Status);
    }

    [Fact]
    public void Lookup_OnWindowsKeyDpapiThatBunWrote_ReturnsTheKey()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "CI-pending: DPAPI needs a Windows runner");
        Assert.SkipUnless(ExecutableLookup.Which("bun") is not null, "bun is not on PATH");
        Assert.SkipWhen(
            OperatingSystem.IsWindows() && System.Runtime.InteropServices.RuntimeInformation.OSArchitecture == System.Runtime.InteropServices.Architecture.Arm64,
            "powershell.exe hangs for 60 s on the Windows arm64 runner, so the Bun DPAPI backend cannot answer"
        );

        var written = RunBun("process.stdout.write(await backend.store(process.env.DG_DPAPI_KEY as string));", Key);
        var lookup = new DpapiBackend(KeyPath, NoEnv).Lookup();

        if (System.Text.Encoding.UTF8.GetString(written.Stdout.Span) != "stored")
            Assert.Fail($"{Describe("bun store", written)}\n{Probes()}");
        Assert.Equal(KeychainStatus.Found, lookup.Status);
        Assert.Equal(Key, lookup.Key!.Reveal());
    }

    [Fact]
    public void Bun_OnWindowsKeyDpapiThatCSharpWrote_ReadsTheKey()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "CI-pending: DPAPI needs a Windows runner");
        Assert.SkipUnless(ExecutableLookup.Which("bun") is not null, "bun is not on PATH");
        Assert.SkipWhen(
            OperatingSystem.IsWindows() && System.Runtime.InteropServices.RuntimeInformation.OSArchitecture == System.Runtime.InteropServices.Architecture.Arm64,
            "powershell.exe hangs for 60 s on the Windows arm64 runner, so the Bun DPAPI backend cannot answer"
        );
        Assert.Equal(StoreOutcome.Stored, new DpapiBackend(KeyPath, NoEnv).Store(Key));

        var read = RunBun("const found = await backend.lookup();\nprocess.stdout.write(found.status === 'found' ? found.keyBase64 : found.status);", Key);

        if (System.Text.Encoding.UTF8.GetString(read.Stdout.Span) != Key)
            Assert.Fail($"{Describe("bun lookup", read)}\n{Probes()}");
    }
}

using Dg.Core.Paths;
using Dg.Core.Process;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.Crypto;

public sealed class DpapiBackendTests : IDisposable
{
    private const string Key = "dGVzdC1rZXktYnl0ZXMtZm9yLXN0b3JlLWNoZWNr";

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
        return ProcessLauncher.Capture(new ProcessStart("bun", ["run", script]) { Environment = environment }, TimeSpan.FromSeconds(60));
    }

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

        var written = RunBun("process.stdout.write(await backend.store(process.env.DG_DPAPI_KEY as string));", Key);
        var lookup = new DpapiBackend(KeyPath, NoEnv).Lookup();

        Assert.Equal("stored", System.Text.Encoding.UTF8.GetString(written.Stdout.Span));
        Assert.Equal(KeychainStatus.Found, lookup.Status);
        Assert.Equal(Key, lookup.Key!.Reveal());
    }

    [Fact]
    public void Bun_OnWindowsKeyDpapiThatCSharpWrote_ReadsTheKey()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "CI-pending: DPAPI needs a Windows runner");
        Assert.SkipUnless(ExecutableLookup.Which("bun") is not null, "bun is not on PATH");
        Assert.Equal(StoreOutcome.Stored, new DpapiBackend(KeyPath, NoEnv).Store(Key));

        var read = RunBun("const found = await backend.lookup();\nprocess.stdout.write(found.status === 'found' ? found.keyBase64 : found.status);", Key);

        Assert.Equal(Key, System.Text.Encoding.UTF8.GetString(read.Stdout.Span));
    }
}

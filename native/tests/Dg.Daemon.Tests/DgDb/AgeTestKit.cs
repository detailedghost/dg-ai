using Dg.Core.Json;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.DgDb;

internal static class AgeTestKit
{
    public const string Home = "/home/someone";

    public const string FakeDek = "12345678901234567890123456789012";

    public static JsValue Identity { get; } = Load("identity.json");

    public static JsValue Core { get; } = Load("core.json");

    public static JsValue Cred { get; } = Load("cred.json");

    public static string IdentityLine(char filler = 'Q') => "AGE-SECRET-KEY-PQ-" + "1" + new string(filler, 40);

    public static string ClassicLine() => "AGE-SECRET-KEY-" + "1" + new string('Q', 40);

    public static string Expand(string text, string file) => text.Replace("{file}", file, StringComparison.Ordinal);

    public static KeychainSeams Seams(
        IReadOnlyDictionary<string, string?> env,
        Func<string, IKeychainBackend>? backendFor = null
    ) =>
        new(Dg.Core.Paths.DgPlatform.Linux, env, Home) { BackendFor = backendFor };

    private static JsValue Load(string name) =>
        JsJson.Parse(File.ReadAllBytes(RepoPaths.Combine("pkg", "common", "fixtures", "dgdb", name)));
}

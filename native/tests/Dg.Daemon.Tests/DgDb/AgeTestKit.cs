using Dg.Core.Json;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.DgDb;

internal static class AgeTestKit
{
    public const string Home = "/home/someone";

    public const string FakeDek = "12345678901234567890123456789012";

    public const string Recording = """
        #!/bin/sh
        printf '%s\n' "$@" > "$DIR/argv.txt"
        env > "$DIR/env.txt"
        cat > "$DIR/stdin.txt"
        printf '%s' "$4" > "$DIR/file.txt"
        (stat -c '%a' "$4" || stat -f '%Lp' "$4") > "$DIR/file-mode.txt" 2>/dev/null
        (stat -c '%a' "$(dirname "$4")" || stat -f '%Lp' "$(dirname "$4")") > "$DIR/dir-mode.txt" 2>/dev/null
        cp "$4" "$DIR/seen.age" 2>/dev/null
        printf '12345678901234567890123456789012'
        """;

    public const string Unwrapping = """
        #!/bin/sh
        cat > /dev/null
        printf '12345678901234567890123456789012'
        printf '%s\n' "$@" > "$DIR/argv.txt"
        """;

    public const string Failing = """
        #!/bin/sh
        cat > /dev/null
        printf 'no identity matched any of the recipients\nsecond stderr line\n' >&2
        exit 1
        """;

    public const string Hanging = """
        #!/bin/sh
        printf '%s' "$4" > "$DIR/file.txt"
        exec sleep 600
        """;

    public static JsValue Identity { get; } = Load("identity.json");

    public static JsValue Core { get; } = Load("core.json");

    public static JsValue Cred { get; } = Load("cred.json");

    public static string IdentityLine(char filler = 'Q') => "AGE-SECRET-KEY-PQ-" + "1" + new string(filler, 40);

    public static string ClassicLine() => "AGE-SECRET-KEY-" + "1" + new string('Q', 40);

    public static string Expand(string text, string file) => text.Replace("{file}", file, StringComparison.Ordinal);

    public static string Recorded(this FakeTool tool, string name) =>
        File.Exists(Path.Combine(tool.Directory, name)) ? File.ReadAllText(Path.Combine(tool.Directory, name)) : string.Empty;

    public static Dictionary<string, string?> DirEnv(FakeTool tool, params (string Name, string Value)[] extra)
    {
        var env = new Dictionary<string, string?>(tool.Env(), StringComparer.Ordinal)
        {
            ["PATH"] = $"/usr/bin{Path.PathSeparator}/bin",
            ["DG_AGE_DIR"] = tool.Directory,
        };
        foreach (var (name, value) in extra)
            env[name] = value;
        return env;
    }

    public static Dictionary<string, string?> PathEnv(FakeTool tool, params (string Name, string Value)[] extra)
    {
        var env = new Dictionary<string, string?>(tool.Env(), StringComparer.Ordinal)
        {
            ["PATH"] = $"{tool.Directory}{Path.PathSeparator}/usr/bin{Path.PathSeparator}/bin",
        };
        foreach (var (name, value) in extra)
            env[name] = value;
        return env;
    }

    public static KeychainSeams Seams(
        IReadOnlyDictionary<string, string?> env,
        Func<string, IKeychainBackend>? backendFor = null
    ) =>
        new(Dg.Core.Paths.DgPlatform.Linux, env, Home) { BackendFor = backendFor };

    private static JsValue Load(string name) =>
        JsJson.Parse(File.ReadAllBytes(RepoPaths.Combine("pkg", "common", "fixtures", "dgdb", name)));
}

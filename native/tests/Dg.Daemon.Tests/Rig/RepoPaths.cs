using System.Globalization;
using System.Text.RegularExpressions;

namespace Dg.Daemon.Tests.Rig;

internal static partial class RepoPaths
{
    public static string Root { get; } = FindRoot();

    public static string Combine(params string[] parts) => Path.Combine([Root, .. parts]);

    public static string DaemonPackageVersion() =>
        Capture(File.ReadAllText(Combine("pkg", "dg-daemon", "package.json")), PackageVersionPattern());

    public static string StatusPackageVersion() =>
        Capture(File.ReadAllText(Combine("pkg", "dg-daemon", "src", "server", "status.ts")), StatusVersionPattern());

    public static int ChatConstant(string name) => checked((int)ChatLimit(name));

    public static long ChatLimit(string name) =>
        long.Parse(
            Capture(File.ReadAllText(Combine("pkg", "common", "src", "chat-format.ts")), ConstantPattern(name))
                .Replace("_", "", StringComparison.Ordinal),
            CultureInfo.InvariantCulture
        );

    private static Regex ConstantPattern(string name) =>
        new($@"export const {Regex.Escape(name)} = ([\d_]+)", RegexOptions.CultureInvariant);

    private static string Capture(string text, Regex pattern) =>
        pattern.Match(text) is { Success: true } match
            ? match.Groups[1].Value
            : throw new InvalidOperationException($"no match for {pattern}");

    [GeneratedRegex("\"version\":\\s*\"([^\"]+)\"")]
    private static partial Regex PackageVersionPattern();

    [GeneratedRegex("DG_DAEMON_PACKAGE_VERSION = \"([^\"]+)\"")]
    private static partial Regex StatusVersionPattern();

    private static string FindRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            if (File.Exists(Path.Combine(dir.FullName, "native", "Dg.slnx")))
                return dir.FullName;
        }
        throw new InvalidOperationException("the repo root with native/Dg.slnx was not found above the test binary");
    }
}

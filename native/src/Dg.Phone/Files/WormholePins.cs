using System.Text.RegularExpressions;

namespace Dg.Phone.Files;

public static partial class WormholePins
{
    public const string Version = "1.0.8";
    public const string ReleaseUrl =
        "https://github.com/psanford/wormhole-william/releases/download/v" + Version + "/";
    public const string ToolsDir = "tools";

    private const string Base32 = "abcdefghijklmnopqrstuvwxyz234567";

    public static IReadOnlyDictionary<string, string> Sha256 { get; } =
        new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["wormhole-william-darwin-amd64"] =
                "104db5d55bf08989bec53911cf66805806f5eb6133550a5046c6202741d60bdd",
            ["wormhole-william-darwin-arm64"] =
                "2d1204a1cf6f3f73e16965b90aa6682cab28eae3d5411c4094a9b7e4b650a70c",
            ["wormhole-william-freebsd-amd64"] =
                "8b4a3a9c8eca7d1f911832387ccf19c146e37032eeedb8b643a724c8140a5aad",
            ["wormhole-william-linux-amd64"] =
                "a6e501a9f3555617d980d8de49fb2f91783c27cfd875cb42a1ac5cf8fc11205d",
            ["wormhole-william-linux-arm5"] =
                "b1e889bcfe28b25c7170d0f0fe291344435a73dfd4311681bc36d6642db9a2e0",
            ["wormhole-william-linux-arm6"] =
                "e2565b8f20cab5bf2b50d695356d01a27d2443115b5fafd87c238ffcbd90f084",
            ["wormhole-william-linux-arm64"] =
                "d1b727288bda91463e35e0312c102d35a95c77eb638aa6567eb6f2cc6f2759e8",
            ["wormhole-william-linux-arm7"] =
                "fafa84260572e00bc46d179b4857195c54ade365b7bf80669dc40dc8a6ab86ed",
            ["wormhole-william-netbsd-amd64"] =
                "81ca17d38f9fe26569c45d997ee123993a1f0784fbe1576f7187175b5711bba6",
            ["wormhole-william-windows-386.exe"] =
                "a924c37a8a255d6a1d4ae949bcec2c30502f5f08d268b06002f63b91384ac742",
            ["wormhole-william-windows-amd64.exe"] =
                "3070dfb895630fc01b4deabeffc3574681bb63f1dbd82f959aa663a6e09891fe",
            ["wormhole-william-windows-arm64.exe"] =
                "2576d9448ea07d8faef8ac506492f6aa07ae9a011c734554c1ff15992b5d5250",
        };

    [GeneratedRegex(@"^[0-9]{1,16}-[a-z2-7]{20,40}\z")]
    public static partial Regex CodePattern();

    public static string? Asset(string platform, string arch) =>
        $"{platform}-{arch}" switch
        {
            "linux-x64" => "wormhole-william-linux-amd64",
            "linux-arm64" => "wormhole-william-linux-arm64",
            "darwin-x64" => "wormhole-william-darwin-amd64",
            "darwin-arm64" => "wormhole-william-darwin-arm64",
            "win32-x64" => "wormhole-william-windows-amd64.exe",
            "win32-arm64" => "wormhole-william-windows-arm64.exe",
            _ => null,
        };

    public static string HostPlatform() =>
        OperatingSystem.IsWindows() ? "win32"
        : OperatingSystem.IsMacOS() ? "darwin"
        : OperatingSystem.IsLinux() ? "linux"
        : "freebsd";

    public static string HostArch() =>
        System.Runtime.InteropServices.RuntimeInformation.ProcessArchitecture switch
        {
            System.Runtime.InteropServices.Architecture.X64 => "x64",
            System.Runtime.InteropServices.Architecture.Arm64 => "arm64",
            System.Runtime.InteropServices.Architecture.X86 => "ia32",
            System.Runtime.InteropServices.Architecture.Arm => "arm",
            var other => other.ToString().ToLowerInvariant(),
        };

    public static string NewCode()
    {
        Span<char> digits = stackalloc char[8];
        digits[0] = (char)('0' + System.Security.Cryptography.RandomNumberGenerator.GetInt32(1, 10));
        for (var i = 1; i < digits.Length; i++)
            digits[i] = (char)('0' + System.Security.Cryptography.RandomNumberGenerator.GetInt32(10));
        return $"{digits}-{ToBase32(System.Security.Cryptography.RandomNumberGenerator.GetBytes(16))}";
    }

    public static string FormatBytes(long bytes)
    {
        if (bytes < 1000)
            return $"{bytes} B";
        double divisor = 1000;
        var exponent = 0;
        for (var n = bytes / 1000; n >= 1000; n /= 1000)
        {
            divisor *= 1000;
            exponent++;
        }
        var value = bytes / divisor;
        var unit = $"{"kMGTPE"[exponent]}B";
        var quarters = value * 4;
        if (Math.Floor(quarters) != quarters || quarters % 2 == 0)
            return $"{value.ToString("F1", System.Globalization.CultureInfo.InvariantCulture)} {unit}";
        var tenths = (long)Math.Floor(value * 10);
        if (tenths % 2 == 1)
            tenths++;
        return $"{(tenths / 10.0).ToString("F1", System.Globalization.CultureInfo.InvariantCulture)} {unit}";
    }

    private static string ToBase32(ReadOnlySpan<byte> bytes)
    {
        var builder = new System.Text.StringBuilder(((bytes.Length * 8) + 4) / 5);
        var value = 0;
        var bits = 0;
        foreach (var b in bytes)
        {
            value = ((value << 8) | b) & 0xffff;
            bits += 8;
            while (bits >= 5)
            {
                builder.Append(Base32[(value >> (bits - 5)) & 31]);
                bits -= 5;
            }
        }
        if (bits > 0)
            builder.Append(Base32[(value << (5 - bits)) & 31]);
        return builder.ToString();
    }
}

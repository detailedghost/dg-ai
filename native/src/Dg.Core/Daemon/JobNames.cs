using Dg.Core.Paths;

namespace Dg.Core.Daemon;

public static class JobNames
{
    private const int MaxLength = 64;

    public static bool IsJobName(string name)
    {
        ArgumentNullException.ThrowIfNull(name);
        if (name.Length is 0 or > MaxLength || !IsLowerAlnum(name[0]))
            return false;
        for (var i = 1; i < name.Length; i++)
        {
            if (!IsLowerAlnum(name[i]) && name[i] != '-')
                return false;
        }
        return !IsWindowsDevice(name);
    }

    public static string JobSourceDir(string jobsDir, string source) => UnderRoot(jobsDir, source);

    public static string JobStateDir(string jobStateRoot, string name) => UnderRoot(jobStateRoot, name);

    private static string UnderRoot(string root, string name)
    {
        ArgumentNullException.ThrowIfNull(root);
        if (!IsJobName(name))
            throw new ArgumentException($"dg paths: \"{name}\" is not a valid job or source name");
        return new PathFlavor(LooksWindows(root)).Join(root, name);
    }

    private static bool LooksWindows(string root) =>
        root.Length >= 3 && char.IsAsciiLetter(root[0]) && root[1] == ':' && root[2] is '\\' or '/' || root.StartsWith(@"\\", StringComparison.Ordinal);

    private static bool IsLowerAlnum(char c) => c is (>= 'a' and <= 'z') or (>= '0' and <= '9');

    private static bool IsWindowsDevice(string name) =>
        name switch
        {
            "con" or "prn" or "aux" or "nul" => true,
            { Length: 4 } when name[3] is >= '1' and <= '9' => name.StartsWith("com", StringComparison.Ordinal) || name.StartsWith("lpt", StringComparison.Ordinal),
            _ => false,
        };
}

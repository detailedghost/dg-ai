using System.Buffers;
using Dg.Core.Json;
using Dg.Daemon.Config;
using Dg.Daemon.Credentials;

namespace Dg.Daemon.Assets;

/// <summary>The <c>assetDirectory</c> key of config.json, as in assets/config.ts.</summary>
public static class AssetDirectory
{
    public const string ConfigKey = "assetDirectory";

    public static string Setting(string configPath, string assetsDir) =>
        ConfigStore.ReadTolerant(configPath).TryGetProperty(ConfigKey, out var value) && value is { Kind: JsKind.String } && value.AsString() is { Length: > 0 } dir
            ? dir
            : assetsDir;

    public static string Root(string configPath, string assetsDir) => AssetFiles.Root(Setting(configPath, assetsDir));

    /// <summary>Returns null when the directory is usable, else the Bun reason text.</summary>
    public static string? Invalid(string dir)
    {
        if (!IsAbsolute(dir))
            return $"{dir} is not an absolute path";
        if (dir.Contains('\0'))
            return "not a directory: path must not contain null bytes";
        EntryKind kind;
        try
        {
            kind = AssetFiles.Lstat(dir);
        }
        catch (IOException ex)
        {
            return $"not a directory: {ex.Message}";
        }
        return kind switch
        {
            EntryKind.Missing => $"not a directory: ENOENT: no such file or directory, lstat '{dir}'",
            EntryKind.Symlink => $"{dir} is a symbolic link",
            not EntryKind.Directory => $"{dir} is not a directory",
            _ when !OperatingSystem.IsWindows() && !PosixAccess.IsWritable(dir) => $"not writable: EACCES: permission denied, access '{dir}'",
            _ => null,
        };
    }

    public static void Save(string configPath, string dir)
    {
        var buffer = new ArrayBufferWriter<byte>();
        new JsJsonWriter(buffer).String(dir);
        ConfigStore.Write(configPath, new Dictionary<string, JsValue?> { [ConfigKey] = JsJson.Parse(buffer.WrittenSpan) });
    }

    private static bool IsAbsolute(string dir) =>
        OperatingSystem.IsWindows()
            ? Path.IsPathFullyQualified(dir) || dir.StartsWith('/') || dir.StartsWith('\\')
            : dir.StartsWith('/');
}

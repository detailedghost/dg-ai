using Dg.Core.Json;
using Dg.Daemon.Jobs;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Services;

/// <summary>services/env-file.ts: KEY=VALUE lines and the private regular file check on the open handle.</summary>
public static class EnvFile
{
    private const int GroupAndWorldBits = 0x3F;
    private const long MaxBytes = 16 * 1024 * 1024;

    public static WireResult<IReadOnlyDictionary<string, string>> Parse(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        var env = new Dictionary<string, string>(StringComparer.Ordinal);
        var index = 0;
        foreach (var raw in text.Split('\n'))
        {
            var line = JsWhiteSpace.Trim(raw.EndsWith('\r') ? raw[..^1] : raw);
            if (line.Length == 0 || line[0] == '#')
                continue;
            index++;
            var eq = line.IndexOf('=', StringComparison.Ordinal);
            var key = eq < 0 ? "" : JsWhiteSpace.Trim(line[..eq]);
            if (!EnvKey.Matches(key))
                return WireResult<IReadOnlyDictionary<string, string>>.Fail($"env file entry {index} is not KEY=VALUE");
            env[key] = Unquote(JsWhiteSpace.Trim(line[(eq + 1)..]));
        }
        return WireResult<IReadOnlyDictionary<string, string>>.Ok(env);
    }

    public static WireResult<IReadOnlyDictionary<string, string>> Load(string path)
    {
        ArgumentNullException.ThrowIfNull(path);
        FileReadOutcome outcome;
        byte[] bytes;
        int mode;
        try
        {
            outcome = RegularFileRead.TryRead(path, MaxBytes, out bytes, out mode);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return WireResult<IReadOnlyDictionary<string, string>>.Fail(ex.Message);
        }
        return outcome switch
        {
            FileReadOutcome.Missing => WireResult<IReadOnlyDictionary<string, string>>.Fail($"ENOENT: no such file or directory, open '{path}'"),
            FileReadOutcome.NotRegular => WireResult<IReadOnlyDictionary<string, string>>.Fail($"env file is not a regular file: {path}"),
            _ when !OperatingSystem.IsWindows() && (mode & GroupAndWorldBits) != 0 => WireResult<IReadOnlyDictionary<string, string>>.Fail(
                $"env file {path} is readable by other users; run chmod 600 on it"
            ),
            FileReadOutcome.TooLarge => WireResult<IReadOnlyDictionary<string, string>>.Fail($"env file is too large: {path}"),
            _ => Parse(new System.Text.UTF8Encoding(false).GetString(bytes)),
        };
    }

    private static string Unquote(string value)
    {
        if (value.Length < 2)
            return value;
        var quote = value[0];
        return (quote is '"' or '\'') && value[^1] == quote ? value[1..^1] : value;
    }
}

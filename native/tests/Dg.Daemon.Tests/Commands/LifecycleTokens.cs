using System.Text.RegularExpressions;

namespace Dg.Daemon.Tests.Commands;

internal sealed partial class Tokens(LifecycleRig rig, int port)
{
    public static string SystemdPath(string path) =>
        path.Replace("\\", "\\\\", StringComparison.Ordinal).Replace("%", "%%", StringComparison.Ordinal);

    public string Apply(string text, Func<string, string>? encode = null)
    {
        var encoder = encode ?? (value => value);
        var expanded = PathToken().Replace(
            text,
            match => encoder(PathOf(match.Groups[1].Value) + match.Groups[2].Value.Replace('/', Path.DirectorySeparatorChar))
        );
        return expanded.Replace("$PORT", port.ToString(System.Globalization.CultureInfo.InvariantCulture), StringComparison.Ordinal);
    }

    public byte[] ApplyUtf16(byte[] bytes) =>
        bytes is [0xFF, 0xFE, ..] ? [0xFF, 0xFE, .. System.Text.Encoding.Unicode.GetBytes(Apply(System.Text.Encoding.Unicode.GetString(bytes, 2, bytes.Length - 2)))] : bytes;

    private string PathOf(string name) =>
        name switch
        {
            "PIDFILE" => rig.Paths.PidPath,
            "DG_HOME" => rig.Env["DG_HOME"]!,
            "DATA" => rig.Paths.DataDir,
            "DAEMON_DIR" => rig.Paths.DaemonDir,
            "SELF" => rig.SelfPath,
            _ => rig.HomeDir,
        };

    [GeneratedRegex(@"\$(DG_HOME|DAEMON_DIR|DATA|PIDFILE|SELF|HOME)((?:/[A-Za-z0-9._-]+)*)")]
    private static partial Regex PathToken();
}

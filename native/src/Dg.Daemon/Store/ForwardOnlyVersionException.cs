using System.Globalization;

namespace Dg.Daemon.Store;

public sealed class ForwardOnlyVersionException(int recordedVersion, int supportedVersion)
    : Exception(Format(recordedVersion, supportedVersion))
{
    public int RecordedVersion { get; } = recordedVersion;

    public int SupportedVersion { get; } = supportedVersion;

    public static string Format(int recordedVersion, int supportedVersion) =>
        $"database schema user_version {recordedVersion.ToString(CultureInfo.InvariantCulture)} is newer than this binary's supported version {supportedVersion.ToString(CultureInfo.InvariantCulture)} — refusing to open a database written by a newer build";
}

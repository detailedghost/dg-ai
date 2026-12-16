using System.Globalization;

namespace Dg.Daemon.DgDb;

public sealed class DgDbForwardOnlyException(string domain, long recorded, long supported)
    : Exception(Format(domain, recorded, supported))
{
    public string Domain { get; } = domain;

    public long Recorded { get; } = recorded;

    public long Supported { get; } = supported;

    public static string Format(string domain, long recorded, long supported) =>
        $"dg.db domain \"{domain}\" is at version {recorded.ToString(CultureInfo.InvariantCulture)}, newer than this build supports ({supported.ToString(CultureInfo.InvariantCulture)}); upgrade dg";
}

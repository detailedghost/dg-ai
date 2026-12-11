namespace Dg.Daemon.Wire;

public static class CliWire
{
    public const string SessionIdHeader = "X-Dg-Session-Id";
    public const string SessionTokenHeader = "X-Dg-Session-Token";
    public const string GrantPrefixHeader = "X-Dg-Grant-Prefix";
    public const string GrantTokenHeader = "X-Dg-Grant-Token";
    public const string OwnerTokenHeader = "X-Dg-Owner-Token";
    public const string AssetFilenameHeader = "X-Dg-Filename";
}

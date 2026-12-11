namespace Dg.Daemon.Wire;

public static class ChatFormat
{
    public const int ProtocolVersion = 1;
    public const int DefaultPort = 47823;
    public const int PortFallbackCount = 9;
    public const long MaxAssetBytes = 26_214_400;
    public const string HealthPath = "/healthz";
    public const string LegacyHealthPath = "/health";
    public const string StatusPath = "/status";
}

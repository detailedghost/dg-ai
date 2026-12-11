using System.Text;

namespace Dg.Daemon.Host;

public sealed record DaemonResponse(int Status, string ContentType, ReadOnlyMemory<byte> Body)
{
    public bool UpgradeToWebSocket { get; init; }

    public bool NoSniff { get; init; }

    public IReadOnlyList<KeyValuePair<string, string>> Headers { get; init; } = [];

    public static DaemonResponse Empty(int status) => new(status, "", ReadOnlyMemory<byte>.Empty);

    public static DaemonResponse Text(int status, string text) =>
        new(status, "text/plain; charset=utf-8", Encoding.UTF8.GetBytes(text));

    public static DaemonResponse InternalError { get; } = Text(500, "internal error") with { NoSniff = true };

    public static DaemonResponse Json(string json) =>
        new(200, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(json)) { NoSniff = true };

    public static DaemonResponse Json(ReadOnlyMemory<byte> json) =>
        new(200, "application/json; charset=utf-8", json) { NoSniff = true };

    public static DaemonResponse Upgrade() => Empty(101) with { UpgradeToWebSocket = true };

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Status = ").Append(Status).Append(", Upgrade = ").Append(UpgradeToWebSocket).Append(", NoSniff = ").Append(NoSniff);
        return true;
    }
}

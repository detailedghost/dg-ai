namespace Dg.Phone.Receive;

public sealed record StoredRow(
    string Direction,
    string Contact,
    long Call,
    string? ThreadId,
    string? Ext,
    string? PeerExt
);

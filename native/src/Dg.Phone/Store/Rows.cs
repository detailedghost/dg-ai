namespace Dg.Phone.Store;

public sealed record KeyRow(string Id, string? Nsec, long InStore, long CreatedAt);

public sealed record KeyWrite(string Id, string? Nsec, long InStore);

public sealed record ContactRow(
    string Npub,
    string Handle,
    string Relays,
    string KeyId,
    long AddedAt,
    string Via,
    long? LastSeen,
    string? OriginNpub,
    string? Runtime
);

public sealed record ContactWrite(
    string Npub,
    string Handle,
    string Relays,
    string KeyId,
    long AddedAt,
    string Via,
    string? OriginNpub = null,
    string? Runtime = null
);

public sealed record IdentityRow(string Handle, string KeyId, string Runtime);

public sealed record InviteRow(
    string Secret,
    long ExpiresAt,
    string AsName,
    string? Name,
    string KeyId,
    string Relays
);

public sealed record MessageRow(
    string Id,
    string Direction,
    long Ts,
    string Sender,
    string Contact,
    string Text,
    long Call,
    long? ReadAt,
    long Attempts,
    string? ThreadId,
    string? File,
    long Phi,
    long ReceivedAt,
    long? DeliveredAt,
    string? Ext,
    string? PeerExt
);

public sealed record MessageFilter(string? Sender = null, string? PeerExt = null, string? Direction = null, long? Since = null, string? Grep = null);

public sealed record MessageWrite(
    string Id,
    string Direction,
    long Ts,
    string Sender,
    string Contact,
    string Text,
    long Call,
    string? ThreadId = null,
    string? File = null,
    bool Phi = false,
    string? Ext = null,
    string? PeerExt = null
);

public sealed record ImageFetchRow(
    string MessageId,
    string Sender,
    string KeyId,
    string X,
    string Ox,
    long Size,
    string Key,
    string Nonce,
    long Attempts,
    long NextAt,
    long Deadline
);

public sealed record ImageFetchWrite(
    string MessageId,
    string Sender,
    string KeyId,
    string X,
    string Ox,
    long Size,
    string Key,
    string Nonce,
    long NextAt,
    long Deadline
);

public sealed record ThreadRow(
    string Id,
    string Handle,
    string Subject,
    string KeyId,
    long CreatedAt,
    string Via
);

public sealed record PendingThreadRow(
    string RumorId,
    string RoomId,
    string Sender,
    string Members,
    string? Subject,
    string Text,
    long Ts,
    long Noticed,
    long ReceivedAt,
    long Phi
);

public sealed record PendingThreadWrite(
    string RumorId,
    string RoomId,
    string Sender,
    string Members,
    string? Subject,
    string Text,
    long Ts,
    bool Phi = false
);

public sealed record VaultItemRow(
    string Id,
    string Name,
    string Sender,
    string Type,
    long Size,
    string KeyPeriod,
    long CreatedAt,
    long ExpiresAt,
    string? Ext
);

public sealed record HeldRoster(string Body, string Intent);

public sealed record HeldNotice(string Text, long Ts);

namespace Dg.Phone.Receive;

public sealed record ImageOffer(string X, string Ox, long Size, string Key, string Nonce);

public sealed record ImageAdmission(ImageOffer Offer, string KeyId);

public sealed record ThreadMeta(
    string RoomId,
    string? Subject,
    IReadOnlyList<string> MemberPubs,
    IReadOnlyList<string> MemberNpubs,
    string KeyId
);

public sealed record Message(string Id, long Ts, string From, string Text)
{
    public bool Call { get; init; }

    public ThreadMeta? Thread { get; init; }

    public ImageAdmission? Image { get; init; }

    public bool Phi { get; init; }

    public string? Ext { get; init; }

    public string? FromExt { get; init; }

    /// <summary>Set by catch-up for a room message, whose id is the rumor id.</summary>
    public string? WrapId { get; init; }
}

public sealed record HeldThread(
    string RumorId,
    string RoomId,
    string SenderNpub,
    IReadOnlyList<string> MemberNpubs,
    string? Subject,
    string Text,
    long Ts,
    bool Phi
);

public sealed record ControlRumor(
    string Id,
    string WrapId,
    int Kind,
    string From,
    string KeyId,
    long CreatedAt,
    IReadOnlyList<IReadOnlyList<string>> Tags
);

public enum AdmissionVia
{
    Number,
    Invite,
}

public sealed record NewContact(
    string PubkeyHex,
    string Npub,
    string KeyId,
    AdmissionVia Via,
    string SuggestedHandle
)
{
    public string? InviteSecret { get; init; }

    public string? NumberSecret { get; init; }

    public IReadOnlyList<string>? Relays { get; init; }
}

public sealed record Reaccept(string Npub, string KeyId);

public sealed record Admitted(Message Message, Gate Gate)
{
    public NewContact? NewContact { get; init; }

    public Reaccept? Reaccept { get; init; }
}

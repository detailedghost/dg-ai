namespace Dg.Phone.Receive;

public enum ThreadKind
{
    Message,
    Hold,
    Drop,
}

public sealed record ThreadView(
    ThreadKind Kind,
    string RoomId,
    string? Subject,
    IReadOnlyList<string> MemberPubs,
    IReadOnlyList<string> MemberNpubs,
    string RumorId,
    string SenderNpub,
    long Ts,
    string Text,
    string PubkeyPrefix
)
{
    public DropReason? Reason { get; init; }

    public string? KeyId { get; init; }

    public ImageOffer? Offer { get; init; }

    public bool Phi { get; init; }

    public string? FromExt { get; init; }

    public HeldThread ToHeld() =>
        new(RumorId, RoomId, SenderNpub, MemberNpubs, Subject, Text, Ts, Phi);

    public Message ToMessage(string keyId) =>
        new(RumorId, Ts, SenderNpub, Text)
        {
            Image = Offer is null ? null : new ImageAdmission(Offer, keyId),
            Phi = Phi,
            FromExt = FromExt,
            Thread = new ThreadMeta(RoomId, Subject, MemberPubs, MemberNpubs, keyId),
        };
}

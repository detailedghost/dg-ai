namespace Dg.Phone.Direct.Offer;

public sealed record DirectRumor(
    string Id,
    string WrapId,
    int WrapKind,
    string From,
    string KeyId,
    long CreatedAt,
    bool FromContact,
    IReadOnlyList<IReadOnlyList<string>> Tags
);

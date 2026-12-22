using System.Net;

namespace Dg.Phone.Direct.Offer;

public enum DirectOp
{
    Offer,
    Answer,
    Close,
}

public enum DirectTransport
{
    Tcp,
}

public enum DirectKind
{
    Lan,
    V6,
    Srflx,
    Guess,
    Map,
}

public sealed record DirectCandidate(
    DirectTransport Transport,
    DirectKind Kind,
    IPEndPoint Endpoint
);

public sealed record DirectBody(
    DirectOp Op,
    string Sid,
    long Exp,
    string Fp,
    long? T0,
    IReadOnlyList<DirectCandidate> Candidates
);

public enum DirectParseStatus
{
    Ok,
    TooLarge,
    Malformed,
    UnknownVersion,
    BadSid,
    BadFp,
    TooManyCandidates,
}

public readonly record struct DirectParse(DirectParseStatus Status, DirectBody? Body = null)
{
    public bool IsOk => Status == DirectParseStatus.Ok;
}

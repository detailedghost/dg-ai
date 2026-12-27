using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Send;

namespace Dg.Phone.Local;

internal static class LocalProtocol
{
    public const int Version = 1;
    public const int MaxFrameBytes = 256 * 1024;
    public const int MaxClients = 32;
    public const int MaxPublishPerClient = 4;
    public const int MaxRelays = 16;
    public const int SubscriberQueue = 256;
    public const string HelloOp = "hello";
    public const string PublishOp = "publish";
    public const string SubscribeOp = "subscribe";
    public const string LinksOp = "links";
    public const string RowOp = "row";
    public const string FirstOk = "first-ok";
    public const string Full = "full";
    public static readonly TimeSpan HelloTimeout = TimeSpan.FromSeconds(5);
    public static readonly TimeSpan ConnectLimit = TimeSpan.FromSeconds(1);
    public static readonly TimeSpan AnswerLimit = TimeSpan.FromSeconds(5);

    /// <summary>The longest publish that the listener can serve, plus one answer.</summary>
    public static readonly TimeSpan PublishLimit =
        SendRelays.InboxLookup
        + RelayTimings.ReconnectDial
        + RelayTimings.Connect
        + TimeSpan.FromMilliseconds(PublishConfirm.MaxMs + RelayPublisher.DefaultReqMs)
        + AnswerLimit;
}

internal sealed record LocalRequest
{
    public required string Op { get; init; }

    public int? Protocol { get; init; }

    public NostrEvent? Event { get; init; }

    public string? To { get; init; }

    public List<string>? Relays { get; init; }

    public string? Mode { get; init; }

    public long? ConfirmMs { get; init; }
}

internal sealed record RelayOutcome(string Relay, string Status, string? Reason)
{
    public const string Ok = "ok";
    public const string Unconfirmed = "unconfirmed";
    public const string Rejected = "rejected";
}

internal sealed record LinkState(string Peer, string State);

internal sealed record LocalReply
{
    public required string Op { get; init; }

    public required bool Ok { get; init; }

    public string? Error { get; init; }

    public int? Protocol { get; init; }

    public string? Via { get; init; }

    public List<RelayOutcome>? Results { get; init; }

    public List<LinkState>? Links { get; init; }

    public string? Id { get; init; }

    public string? Ext { get; init; }

    public string? PeerExt { get; init; }
}

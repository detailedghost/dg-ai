namespace Dg.Phone.Relay;

public sealed record PublishOptions
{
    public long ConfirmMs { get; init; } = RelayPublisher.DefaultConfirmMs;

    public bool ConfirmById { get; init; } = true;

    public long? ReqTimeoutMs { get; init; }
}

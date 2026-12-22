namespace Dg.Phone.Relay;

public sealed record PublishOptions
{
    public long ConfirmMs { get; init; } = RelayPublisher.DefaultConfirmMs;

    public bool ConfirmById { get; init; } = true;

    public long? ReqTimeoutMs { get; init; }

    public long? FirstOkGraceMs { get; init; }

    public IReadOnlyList<string>? FirstOkFrom { get; init; }

    public CancellationToken Lifetime { get; init; }
}

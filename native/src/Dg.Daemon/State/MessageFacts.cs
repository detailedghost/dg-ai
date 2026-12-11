namespace Dg.Daemon.State;

public readonly record struct MessageFacts(DateTimeOffset Now)
{
    public string? LastError { get; init; }
}

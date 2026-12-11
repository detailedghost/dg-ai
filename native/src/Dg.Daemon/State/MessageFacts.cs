using Dg.Core.Credentials;

namespace Dg.Daemon.State;

public readonly record struct MessageFacts(DateTimeOffset Now)
{
    public string? LastError { get; init; }

    public Secret? OwnerToken { get; init; }

    public string? PinnedOrigin { get; init; }

    public RandomBlock? Random { get; init; }

    public long NowMs => Now.ToUnixTimeMilliseconds();
}

namespace Dg.Phone.Hook;

public sealed record HookTarget(IReadOnlyList<string> Argv, long TimeoutMs);

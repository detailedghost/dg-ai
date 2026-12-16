using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.Rig;

internal sealed class FakeKeychain : IKeychainBackend
{
    private readonly Queue<KeychainLookup> _reads;

    public FakeKeychain(string? value, FakeKeychainOptions? options = null)
    {
        Value = value;
        Options = options ?? new FakeKeychainOptions();
        _reads = new Queue<KeychainLookup>(Options.Reads);
        SourceLabel = Options.Label;
    }

    public const string Secret = "ERERERERERERERERERERERERERERERERERERERERERER";

    public const string OtherSecret = "IiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI=";

    public string? Value { get; private set; }

    public FakeKeychainOptions Options { get; }

    public List<string> Calls { get; } = [];

    public List<string> Stored { get; } = [];

    public string? SourceLabel { get; }

    public int Count(string call) => Calls.Count(entry => entry == call);

    public KeychainLookup Lookup()
    {
        Enter("lookup");
        if (_reads.TryDequeue(out var scripted))
            return scripted;
        if (Options.LookupUnreachable)
            return KeychainLookup.Unreachable;
        return Value is null ? KeychainLookup.Absent : KeychainLookup.Found(Value);
    }

    public StoreOutcome Store(string keyBase64)
    {
        Enter("store");
        Stored.Add(keyBase64);
        if (Options.StoreFails)
            return StoreOutcome.Unreachable;
        Value = Options.StoreAs ?? keyBase64;
        return StoreOutcome.Stored;
    }

    public RemoveOutcome Remove()
    {
        Enter("remove");
        if (Options.RemoveFails)
            return RemoveOutcome.Unreachable;
        Value = null;
        return RemoveOutcome.Removed;
    }

    private void Enter(string call)
    {
        Calls.Add(call);
        if (Options.RejectWith is { } message)
            throw new InvalidOperationException(message);
    }
}

internal sealed record FakeKeychainOptions
{
    public string? Label { get; init; }

    public bool StoreFails { get; init; }

    public string? StoreAs { get; init; }

    public bool RemoveFails { get; init; }

    public bool LookupUnreachable { get; init; }

    public string? RejectWith { get; init; }

    public IReadOnlyList<KeychainLookup> Reads { get; init; } = [];
}

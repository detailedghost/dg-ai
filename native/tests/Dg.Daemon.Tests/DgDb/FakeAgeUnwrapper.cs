using Dg.Core.Credentials;
using Dg.Daemon.DgDb;

namespace Dg.Daemon.Tests.DgDb;

/// <summary>An in-process unwrapper that answers every call with the given bytes, or fails with the given text.</summary>
internal sealed class FakeAgeUnwrapper(byte[]? output = null, string? failure = null) : IAgeUnwrapper
{
    public List<string> Identities { get; } = [];

    public List<byte[]> Wrapped { get; } = [];

    public byte[]? LastOutput { get; private set; }

    public byte[] Unwrap(ReadOnlySpan<byte> wrapped, Secret identity)
    {
        Identities.Add(identity.Reveal());
        Wrapped.Add(wrapped.ToArray());
        if (failure is not null)
            throw new AgeException(failure);
        LastOutput = [.. output ?? []];
        return LastOutput;
    }
}

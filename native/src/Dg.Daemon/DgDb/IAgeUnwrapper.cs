using Dg.Core.Credentials;

namespace Dg.Daemon.DgDb;

public interface IAgeUnwrapper
{
    /// <summary>Opens the age file in <paramref name="wrapped"/>; the caller owns the result and clears it.</summary>
    byte[] Unwrap(ReadOnlySpan<byte> wrapped, Secret identity);
}

using System.Security.Cryptography;

namespace Dg.Daemon.Crypto;

public interface IRandomSource
{
    void Fill(Span<byte> destination);

    string NewUuid();
}

public sealed class SystemRandomSource : IRandomSource
{
    public static SystemRandomSource Instance { get; } = new();

    public void Fill(Span<byte> destination) => RandomNumberGenerator.Fill(destination);

    public string NewUuid() => Guid.NewGuid().ToString("D");
}

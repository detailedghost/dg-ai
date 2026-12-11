using System.Security.Cryptography;
using System.Text;

namespace Dg.Core.Credentials;

public sealed class Secret(string value)
{
    public string Reveal() => value;

    public bool FixedTimeEquals(Secret other)
    {
        ArgumentNullException.ThrowIfNull(other);
        return CryptographicOperations.FixedTimeEquals(
            Encoding.UTF8.GetBytes(value),
            Encoding.UTF8.GetBytes(other.Reveal())
        );
    }

    public override string ToString() => "[redacted]";

    public override int GetHashCode() => 0;

    public override bool Equals(object? obj) => ReferenceEquals(this, obj);
}

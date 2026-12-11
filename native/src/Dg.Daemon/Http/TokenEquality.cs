using System.Security.Cryptography;
using System.Text;

namespace Dg.Daemon.Http;

public static class TokenEquality
{
    public static bool Equal(string left, string right)
    {
        var a = Encoding.UTF8.GetBytes(left);
        var b = Encoding.UTF8.GetBytes(right);
        var length = Math.Max(Math.Max(a.Length, b.Length), 1);
        var paddedA = new byte[length];
        var paddedB = new byte[length];
        a.CopyTo(paddedA, 0);
        b.CopyTo(paddedB, 0);
        var same = CryptographicOperations.FixedTimeEquals(paddedA, paddedB);
        return same && a.Length == b.Length;
    }
}

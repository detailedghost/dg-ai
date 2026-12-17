using System.Security.Cryptography;

namespace Dg.Core.Process;

internal sealed class WipingBuffer
{
    private const int FirstCapacity = 256;

    private byte[] _bytes = [];
    private int _length;
    private bool _wiped;

    public int Length => _length;

    internal byte[] Backing => _bytes;

    public bool Write(ReadOnlySpan<byte> data)
    {
        if (_wiped)
            return false;
        if (_length + data.Length > _bytes.Length)
            Grow(_length + data.Length);
        data.CopyTo(_bytes.AsSpan(_length));
        _length += data.Length;
        return true;
    }

    public byte[] ToArray() => _bytes.AsSpan(0, _length).ToArray();

    public void Wipe()
    {
        _wiped = true;
        CryptographicOperations.ZeroMemory(_bytes);
        _length = 0;
    }

    private void Grow(int needed)
    {
        var doubled = (int)Math.Min(Math.Max(_bytes.Length * 2L, FirstCapacity), Array.MaxLength);
        var next = new byte[Math.Max(needed, doubled)];
        _bytes.AsSpan(0, _length).CopyTo(next);
        CryptographicOperations.ZeroMemory(_bytes);
        _bytes = next;
    }
}

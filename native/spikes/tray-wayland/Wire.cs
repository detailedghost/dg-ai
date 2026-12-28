using System.Buffers.Binary;
using System.Text;

namespace Dg.Spikes.Wayland;

public sealed class WireWriter
{
    private byte[] buffer = new byte[128];

    public int Length { get; private set; }

    public ReadOnlySpan<byte> Span => buffer.AsSpan(0, Length);

    public WireWriter UInt(uint value)
    {
        Ensure(4);
        BinaryPrimitives.WriteUInt32LittleEndian(buffer.AsSpan(Length), value);
        Length += 4;
        return this;
    }

    public WireWriter Int(int value) => UInt((uint)value);

    public WireWriter String(string? value)
    {
        if (value is null)
        {
            return UInt(0);
        }
        var count = Encoding.UTF8.GetByteCount(value) + 1;
        UInt((uint)count);
        var padded = (count + 3) & ~3;
        Ensure(padded);
        buffer.AsSpan(Length, padded).Clear();
        Encoding.UTF8.GetBytes(value, buffer.AsSpan(Length));
        Length += padded;
        return this;
    }

    private void Ensure(int extra)
    {
        if (Length + extra > buffer.Length)
        {
            Array.Resize(ref buffer, Math.Max(buffer.Length * 2, Length + extra));
        }
    }
}

public ref struct WireReader(ReadOnlySpan<byte> data)
{
    private readonly ReadOnlySpan<byte> data = data;
    private int position;

    public uint UInt()
    {
        var value = BinaryPrimitives.ReadUInt32LittleEndian(data[position..]);
        position += 4;
        return value;
    }

    public int Int() => (int)UInt();

    public double Fixed() => Int() / 256.0;

    public string String()
    {
        var count = (int)UInt();
        if (count == 0)
        {
            return "";
        }
        var value = Encoding.UTF8.GetString(data.Slice(position, count - 1));
        position += (count + 3) & ~3;
        return value;
    }

    public void Array()
    {
        var count = (int)UInt();
        position += (count + 3) & ~3;
    }
}

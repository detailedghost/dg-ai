using System.Buffers.Binary;
using System.Text;

namespace Dg.Spikes.OwnDBus;

public sealed class DBusWriter
{
    private byte[] buffer = new byte[256];

    public int Length { get; private set; }

    public ReadOnlySpan<byte> Span => buffer.AsSpan(0, Length);

    public void Align(int n)
    {
        var pad = (n - (Length & (n - 1))) & (n - 1);
        Ensure(pad);
        buffer.AsSpan(Length, pad).Clear();
        Length += pad;
    }

    public void Byte(byte value)
    {
        Ensure(1);
        buffer[Length++] = value;
    }

    public void Bool(bool value) => UInt32(value ? 1u : 0u);

    public void Int32(int value) => UInt32((uint)value);

    public void UInt32(uint value)
    {
        Align(4);
        Ensure(4);
        BinaryPrimitives.WriteUInt32LittleEndian(buffer.AsSpan(Length), value);
        Length += 4;
    }

    public void String(string value)
    {
        var count = Encoding.UTF8.GetByteCount(value);
        UInt32((uint)count);
        Ensure(count + 1);
        Encoding.UTF8.GetBytes(value, buffer.AsSpan(Length));
        Length += count;
        buffer[Length++] = 0;
    }

    public void Path(string value) => String(value);

    public void Signature(string value)
    {
        var count = Encoding.UTF8.GetByteCount(value);
        Byte((byte)count);
        Ensure(count + 1);
        Encoding.UTF8.GetBytes(value, buffer.AsSpan(Length));
        Length += count;
        buffer[Length++] = 0;
    }

    public void Bytes(ReadOnlySpan<byte> value)
    {
        Ensure(value.Length);
        value.CopyTo(buffer.AsSpan(Length));
        Length += value.Length;
    }

    public ArrayMark BeginArray(int elementAlignment)
    {
        UInt32(0);
        var at = Length - 4;
        Align(elementAlignment);
        return new ArrayMark(at, Length);
    }

    public void EndArray(ArrayMark mark)
    {
        BinaryPrimitives.WriteUInt32LittleEndian(buffer.AsSpan(mark.LengthAt), (uint)(Length - mark.Start));
    }

    public void VariantString(string value)
    {
        Signature("s");
        String(value);
    }

    public void VariantBool(bool value)
    {
        Signature("b");
        Bool(value);
    }

    public void VariantUInt32(uint value)
    {
        Signature("u");
        UInt32(value);
    }

    public void VariantInt32(int value)
    {
        Signature("i");
        Int32(value);
    }

    public void VariantPath(string value)
    {
        Signature("o");
        Path(value);
    }

    private void Ensure(int extra)
    {
        if (Length + extra > buffer.Length)
        {
            Array.Resize(ref buffer, Math.Max(buffer.Length * 2, Length + extra));
        }
    }

    public readonly record struct ArrayMark(int LengthAt, int Start);
}

public ref struct DBusReader(ReadOnlySpan<byte> data)
{
    private readonly ReadOnlySpan<byte> data = data;

    public int Position { get; private set; }

    public void Align(int n) => Position += (n - (Position & (n - 1))) & (n - 1);

    public byte Byte() => data[Position++];

    public uint UInt32()
    {
        Align(4);
        var value = BinaryPrimitives.ReadUInt32LittleEndian(data[Position..]);
        Position += 4;
        return value;
    }

    public int Int32() => (int)UInt32();

    public string String()
    {
        var count = (int)UInt32();
        var value = Encoding.UTF8.GetString(data.Slice(Position, count));
        Position += count + 1;
        return value;
    }

    public string Signature()
    {
        var count = Byte();
        var value = Encoding.ASCII.GetString(data.Slice(Position, count));
        Position += count + 1;
        return value;
    }
}

using System.Buffers.Binary;
using System.IO.Compression;

namespace Dg.Spikes.Type;

public static class Png
{
    private static readonly byte[] Signature = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    private static readonly uint[] CrcTable = BuildTable();

    public static byte[] Write(uint[] premultipliedArgb, int width, int height)
    {
        var raw = new byte[height * ((width * 4) + 1)];
        for (var y = 0; y < height; y++)
        {
            var row = y * ((width * 4) + 1);
            for (var x = 0; x < width; x++)
            {
                var p = premultipliedArgb[(y * width) + x];
                var a = (int)(p >> 24);
                var o = row + 1 + (x * 4);
                raw[o] = Straight((int)((p >> 16) & 0xff), a);
                raw[o + 1] = Straight((int)((p >> 8) & 0xff), a);
                raw[o + 2] = Straight((int)(p & 0xff), a);
                raw[o + 3] = (byte)a;
            }
        }
        using var compressed = new MemoryStream();
        using (var z = new ZLibStream(compressed, CompressionLevel.SmallestSize, leaveOpen: true))
        {
            z.Write(raw);
        }
        using var output = new MemoryStream();
        output.Write(Signature);
        var header = new byte[13];
        BinaryPrimitives.WriteUInt32BigEndian(header, (uint)width);
        BinaryPrimitives.WriteUInt32BigEndian(header.AsSpan(4), (uint)height);
        header[8] = 8;
        header[9] = 6;
        Chunk(output, "IHDR", header);
        Chunk(output, "IDAT", compressed.ToArray());
        Chunk(output, "IEND", []);
        return output.ToArray();
    }

    public static (uint[] Pixels, int Width, int Height) Read(byte[] png)
    {
        if (!png.AsSpan(0, 8).SequenceEqual(Signature))
        {
            throw new InvalidDataException("not a PNG file");
        }
        var position = 8;
        var width = 0;
        var height = 0;
        using var data = new MemoryStream();
        while (position < png.Length)
        {
            var length = (int)BinaryPrimitives.ReadUInt32BigEndian(png.AsSpan(position));
            var type = System.Text.Encoding.ASCII.GetString(png, position + 4, 4);
            var body = png.AsSpan(position + 8, length);
            if (type == "IHDR")
            {
                width = (int)BinaryPrimitives.ReadUInt32BigEndian(body);
                height = (int)BinaryPrimitives.ReadUInt32BigEndian(body[4..]);
                if (body[8] != 8 || body[9] != 6)
                {
                    throw new InvalidDataException("only 8-bit RGBA is supported");
                }
            }
            else if (type == "IDAT")
            {
                data.Write(body);
            }
            position += 12 + length;
        }
        data.Position = 0;
        using var z = new ZLibStream(data, CompressionMode.Decompress);
        var stride = (width * 4) + 1;
        var raw = new byte[height * stride];
        z.ReadExactly(raw);
        var pixels = new uint[width * height];
        for (var y = 0; y < height; y++)
        {
            Unfilter(raw, y, stride);
            for (var x = 0; x < width; x++)
            {
                var o = (y * stride) + 1 + (x * 4);
                var a = raw[o + 3];
                pixels[(y * width) + x] = ((uint)a << 24) | ((uint)(raw[o] * a / 255) << 16) | ((uint)(raw[o + 1] * a / 255) << 8) | (uint)(raw[o + 2] * a / 255);
            }
        }
        return (pixels, width, height);
    }

    private static byte Straight(int channel, int alpha) => alpha == 0 ? (byte)0 : (byte)Math.Min(255, channel * 255 / alpha);

    private static void Unfilter(byte[] raw, int y, int stride)
    {
        var row = y * stride;
        var filter = raw[row];
        for (var i = 1; i < stride; i++)
        {
            var left = i > 4 ? raw[row + i - 4] : 0;
            var up = y > 0 ? raw[row - stride + i] : 0;
            var upLeft = y > 0 && i > 4 ? raw[row - stride + i - 4] : 0;
            raw[row + i] = (byte)(raw[row + i] + filter switch
            {
                1 => left,
                2 => up,
                3 => (left + up) / 2,
                4 => Paeth(left, up, upLeft),
                _ => 0,
            });
        }
    }

    private static int Paeth(int a, int b, int c)
    {
        var p = a + b - c;
        var pa = Math.Abs(p - a);
        var pb = Math.Abs(p - b);
        var pc = Math.Abs(p - c);
        return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }

    private static void Chunk(Stream output, string type, byte[] body)
    {
        var length = new byte[4];
        BinaryPrimitives.WriteUInt32BigEndian(length, (uint)body.Length);
        output.Write(length);
        var typed = new byte[4 + body.Length];
        System.Text.Encoding.ASCII.GetBytes(type, typed);
        body.CopyTo(typed, 4);
        output.Write(typed);
        var crc = new byte[4];
        BinaryPrimitives.WriteUInt32BigEndian(crc, Crc(typed));
        output.Write(crc);
    }

    private static uint Crc(ReadOnlySpan<byte> data)
    {
        var crc = 0xFFFFFFFFu;
        foreach (var b in data)
        {
            crc = CrcTable[(crc ^ b) & 0xff] ^ (crc >> 8);
        }
        return crc ^ 0xFFFFFFFFu;
    }

    private static uint[] BuildTable()
    {
        var table = new uint[256];
        for (uint n = 0; n < 256; n++)
        {
            var c = n;
            for (var k = 0; k < 8; k++)
            {
                c = (c & 1) != 0 ? 0xEDB88320u ^ (c >> 1) : c >> 1;
            }
            table[n] = c;
        }
        return table;
    }
}

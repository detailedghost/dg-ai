using Dg.Spikes.Type;

namespace Dg.Spikes.Tests;

public sealed class TypeTests
{
    [Fact]
    public void Png_WrittenThenRead_GivesTheSamePixels()
    {
        var pixels = new uint[16 * 4];
        for (var i = 0; i < pixels.Length; i++)
        {
            pixels[i] = 0xFF000000u | (uint)(i * 3 << 16) | (uint)(i << 8) | (uint)(255 - i);
        }

        var (read, width, height) = Png.Read(Png.Write(pixels, 16, 4));

        Assert.Equal((16, 4), (width, height));
        Assert.Equal(pixels, read);
    }

    [Fact]
    public void Render_Twice_GivesTheSameBytesForEachSpecimenFile()
    {
        var first = SpecimenWriter.Render();
        var second = SpecimenWriter.Render();

        Assert.Equal(4, first.Count);
        foreach (var (name, bytes) in first)
        {
            Assert.Equal(bytes, second[name]);
        }
    }

    [Fact]
    public void Draw_TextRun_PutsInkOnTheCanvas()
    {
        var glyphs = Glyphs.Load();
        var canvas = new uint[100 * 30];

        glyphs.Draw(canvas, 100, Face.Regular, "Ag", 4, 22, 20, 0, 0xFFFFFFFF);

        Assert.Contains(canvas, p => p != 0);
    }

    [Fact]
    public void GlyphData_IsAtMostNinetyThousandBytes()
    {
        using var stream = typeof(Glyphs).Assembly.GetManifestResourceStream("GlyphData.bin")!;

        Assert.True(stream.Length <= 90000, $"{stream.Length} bytes");
    }
}

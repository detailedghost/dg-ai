using System.Reflection;

namespace Dg.Spikes.Type;

public enum Face : byte
{
    Regular = 0,
    Bold = 1,
    Mono = 2,
    Light = 3,
}

public sealed class Glyphs
{
    private readonly Dictionary<Face, FaceData> faces = [];

    private Glyphs() { }

    public static Glyphs Load()
    {
        using var stream = typeof(Glyphs).Assembly.GetManifestResourceStream("GlyphData.bin") ?? throw new InvalidOperationException("GlyphData.bin is not embedded");
        using var copy = new MemoryStream();
        stream.CopyTo(copy);
        return Parse(copy.ToArray());
    }

    public static Glyphs Parse(byte[] data)
    {
        var r = new ByteReader(data);
        if (r.Byte() != 0x44 || r.Byte() != 0x47 || r.Byte() != 0x47 || r.Byte() != 3)
        {
            throw new InvalidDataException("unknown glyph data format");
        }
        var glyphs = new Glyphs();
        var faceCount = r.Byte();
        for (var f = 0; f < faceCount; f++)
        {
            var id = (Face)r.Byte();
            var face = new FaceData(r.UInt16(), r.Int16(), r.Int16());
            var count = r.UInt16();
            for (var g = 0; g < count; g++)
            {
                var code = r.UInt16();
                var advance = (int)r.Varint();
                var contours = new GlyphPoint[r.Byte()][];
                for (var c = 0; c < contours.Length; c++)
                {
                    var points = new GlyphPoint[r.Varint()];
                    var x = 0;
                    var y = 0;
                    for (var p = 0; p < points.Length; p++)
                    {
                        var packed = r.Varint();
                        var on = (packed & 1) == 1;
                        var zx = packed >> 1;
                        x += (int)(zx >> 1) ^ -(int)(zx & 1);
                        var zy = r.Varint();
                        y += (int)(zy >> 1) ^ -(int)(zy & 1);
                        points[p] = new GlyphPoint(x, y, on);
                    }
                    contours[c] = points;
                }
                face.Glyphs[code] = new GlyphData(advance, contours);
            }
            glyphs.faces[id] = face;
        }
        return glyphs;
    }

    public double Measure(Face face, string text, double pixelSize, double letterSpacingEm)
    {
        var data = faces[face];
        var width = 0.0;
        foreach (var rune in text)
        {
            width += (Advance(data, rune) * pixelSize / data.UnitsPerEm) + (letterSpacingEm * pixelSize);
        }
        return width;
    }

    public double Draw(uint[] canvas, int stride, Face face, string text, double x, double baseline, double pixelSize, double letterSpacingEm, uint straightArgb)
    {
        var data = faces[face];
        var pen = x;
        var scale = pixelSize / data.UnitsPerEm;
        foreach (var ch in text)
        {
            var polygons = ch == ' ' ? [] : Outline(data, ch, pen, baseline, scale);
            if (polygons.Count > 0)
            {
                Fill(canvas, stride, polygons, straightArgb);
            }
            pen += (Advance(data, ch) * scale) + (letterSpacingEm * pixelSize);
        }
        return pen - x;
    }

    private static int Advance(FaceData data, char ch) => data.Glyphs.TryGetValue(ch, out var glyph) ? glyph.Advance : data.UnitsPerEm / 2;

    private static List<Pt[]> Outline(FaceData data, char ch, double originX, double baseline, double scale)
    {
        var polygons = new List<Pt[]>();
        if (!data.Glyphs.TryGetValue(ch, out var glyph))
        {
            var em = data.UnitsPerEm;
            var box = new[] { new Pt(em * 0.1, 0), new Pt(em * 0.1, em * 0.7), new Pt(em * 0.5, em * 0.7), new Pt(em * 0.5, 0) };
            var inner = new[] { new Pt(em * 0.16, em * 0.06), new Pt(em * 0.44, em * 0.06), new Pt(em * 0.44, em * 0.64), new Pt(em * 0.16, em * 0.64) };
            polygons.Add(Place(box, originX, baseline, scale));
            polygons.Add(Place(inner, originX, baseline, scale));
            return polygons;
        }
        foreach (var contour in glyph.Contours)
        {
            var flat = Flatten(contour);
            if (flat.Count >= 3)
            {
                polygons.Add(Place(flat.ToArray(), originX, baseline, scale));
            }
        }
        return polygons;
    }

    private static Pt[] Place(Pt[] points, double originX, double baseline, double scale)
    {
        var placed = new Pt[points.Length];
        for (var i = 0; i < points.Length; i++)
        {
            placed[i] = new Pt(originX + (points[i].X * scale), baseline - (points[i].Y * scale));
        }
        return placed;
    }

    private static List<Pt> Flatten(GlyphPoint[] contour)
    {
        var points = new List<GlyphPoint>(contour.Length * 2);
        for (var i = 0; i < contour.Length; i++)
        {
            var current = contour[i];
            var next = contour[(i + 1) % contour.Length];
            points.Add(current);
            if (!current.On && !next.On)
            {
                points.Add(new GlyphPoint((current.X + next.X) / 2, (current.Y + next.Y) / 2, true, (current.X + next.X) / 2.0, (current.Y + next.Y) / 2.0));
            }
        }
        var first = points.FindIndex(static p => p.On);
        var flat = new List<Pt>();
        if (first < 0)
        {
            return flat;
        }
        var origin = new Pt(points[first].ExactX, points[first].ExactY);
        flat.Add(origin);
        var last = origin;
        for (var k = 1; k < points.Count; k++)
        {
            var p = points[(first + k) % points.Count];
            if (p.On)
            {
                last = new Pt(p.ExactX, p.ExactY);
                flat.Add(last);
                continue;
            }
            var end = points[(first + k + 1) % points.Count];
            var endPoint = new Pt(end.ExactX, end.ExactY);
            Rasterizer.FlattenQuadratic(flat, last, new Pt(p.ExactX, p.ExactY), endPoint);
            last = endPoint;
            k++;
        }
        return flat;
    }

    private static void Fill(uint[] canvas, int stride, List<Pt[]> polygons, uint straightArgb)
    {
        var minX = double.MaxValue;
        var minY = double.MaxValue;
        var maxX = double.MinValue;
        var maxY = double.MinValue;
        foreach (var polygon in polygons)
        {
            foreach (var p in polygon)
            {
                minX = Math.Min(minX, p.X);
                minY = Math.Min(minY, p.Y);
                maxX = Math.Max(maxX, p.X);
                maxY = Math.Max(maxY, p.Y);
            }
        }
        var left = (int)Math.Floor(minX);
        var top = (int)Math.Floor(minY);
        var width = (int)Math.Ceiling(maxX) - left + 1;
        var height = (int)Math.Ceiling(maxY) - top + 1;
        var shifted = polygons.Select(poly => poly.Select(p => new Pt(p.X - left, p.Y - top)).ToArray()).ToList();
        Rasterizer.Blend(canvas, stride, left, top, Rasterizer.Coverage(width, height, shifted), width, height, straightArgb);
    }

    private sealed record FaceData(int UnitsPerEm, int Ascent, int Descent)
    {
        public Dictionary<int, GlyphData> Glyphs { get; } = [];
    }

    private sealed record GlyphData(int Advance, GlyphPoint[][] Contours);

    private readonly record struct GlyphPoint(int X, int Y, bool On, double ExactX, double ExactY)
    {
        public GlyphPoint(int x, int y, bool on)
            : this(x, y, on, x, y) { }
    }

    private sealed class ByteReader(byte[] data)
    {
        private int position;

        public byte Byte() => data[position++];

        public int UInt16() => data[position++] | (data[position++] << 8);

        public int Int16() => (short)UInt16();

        public uint Varint()
        {
            uint value = 0;
            var shift = 0;
            while (true)
            {
                var b = data[position++];
                value |= (uint)(b & 0x7f) << shift;
                if ((b & 0x80) == 0)
                {
                    return value;
                }
                shift += 7;
            }
        }
    }
}

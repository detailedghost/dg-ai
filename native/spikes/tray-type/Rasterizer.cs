namespace Dg.Spikes.Type;

public readonly record struct Pt(double X, double Y);

public static class Rasterizer
{
    public const int Samples = 4;
    public const int FullCoverage = Samples * Samples;
    private const int QuadraticSteps = 8;

    public static void FlattenQuadratic(List<Pt> into, Pt from, Pt control, Pt to)
    {
        for (var i = 1; i <= QuadraticSteps; i++)
        {
            var t = i / (double)QuadraticSteps;
            var u = 1 - t;
            into.Add(new Pt((u * u * from.X) + (2 * u * t * control.X) + (t * t * to.X), (u * u * from.Y) + (2 * u * t * control.Y) + (t * t * to.Y)));
        }
    }

    public static byte[] Coverage(int width, int height, IReadOnlyList<Pt[]> polygons)
    {
        var coverage = new byte[width * height];
        var crossings = new List<(double X, int Direction)>();
        for (var py = 0; py < height; py++)
        {
            for (var sy = 0; sy < Samples; sy++)
            {
                var y = py + ((sy + 0.5) / Samples);
                crossings.Clear();
                foreach (var polygon in polygons)
                {
                    for (var i = 0; i < polygon.Length; i++)
                    {
                        var a = polygon[i];
                        var b = polygon[(i + 1) % polygon.Length];
                        if ((a.Y <= y && b.Y > y) || (b.Y <= y && a.Y > y))
                        {
                            crossings.Add((a.X + ((y - a.Y) * (b.X - a.X) / (b.Y - a.Y)), b.Y > a.Y ? 1 : -1));
                        }
                    }
                }
                if (crossings.Count < 2)
                {
                    continue;
                }
                crossings.Sort(static (l, r) => l.X.CompareTo(r.X));
                var winding = 0;
                for (var c = 0; c < crossings.Count - 1; c++)
                {
                    winding += crossings[c].Direction;
                    if (winding == 0)
                    {
                        continue;
                    }
                    AddSpan(coverage, width, py, crossings[c].X, crossings[c + 1].X);
                }
            }
        }
        return coverage;
    }

    public static void Blend(uint[] destination, int stride, int originX, int originY, byte[] coverage, int width, int height, uint straightArgb)
    {
        var alpha = (int)(straightArgb >> 24);
        var r = (int)((straightArgb >> 16) & 0xff);
        var g = (int)((straightArgb >> 8) & 0xff);
        var b = (int)(straightArgb & 0xff);
        for (var y = 0; y < height; y++)
        {
            var dy = originY + y;
            if (dy < 0 || (dy * stride) >= destination.Length)
            {
                continue;
            }
            for (var x = 0; x < width; x++)
            {
                var dx = originX + x;
                var c = coverage[(y * width) + x];
                if (c == 0 || dx < 0 || dx >= stride)
                {
                    continue;
                }
                var a = (alpha * c) / FullCoverage;
                var source = Pack(a, r * a / 255, g * a / 255, b * a / 255);
                var index = (dy * stride) + dx;
                destination[index] = Over(source, destination[index]);
            }
        }
    }

    public static uint Over(uint source, uint backdrop)
    {
        var inverse = 255 - (int)(source >> 24);
        return Pack(
            (int)(source >> 24) + ((int)(backdrop >> 24) * inverse / 255),
            (int)((source >> 16) & 0xff) + ((int)((backdrop >> 16) & 0xff) * inverse / 255),
            (int)((source >> 8) & 0xff) + ((int)((backdrop >> 8) & 0xff) * inverse / 255),
            (int)(source & 0xff) + ((int)(backdrop & 0xff) * inverse / 255)
        );
    }

    private static uint Pack(int a, int r, int g, int b) => ((uint)a << 24) | ((uint)r << 16) | ((uint)g << 8) | (uint)b;

    private static void AddSpan(byte[] coverage, int width, int py, double left, double right)
    {
        var first = (int)Math.Ceiling((left * Samples) - 0.5);
        var last = (int)Math.Ceiling((right * Samples) - 0.5) - 1;
        for (var s = Math.Max(first, 0); s <= last && (s / Samples) < width; s++)
        {
            coverage[(py * width) + (s / Samples)]++;
        }
    }
}

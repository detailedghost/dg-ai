namespace Dg.Spikes.Type;

public static class SpecimenWriter
{
    public static IReadOnlyDictionary<string, byte[]> Render()
    {
        var glyphs = Glyphs.Load();
        var files = new Dictionary<string, byte[]>();
        foreach (var (theme, background, ink) in new[] { ("dark", 0xFF111111u, 0xFFE8E8E8u), ("light", 0xFFFFFFFFu, 0xFF0A0A0Au) })
        {
            foreach (var scale in new[] { 1, 2 })
            {
                var width = 360 * scale;
                var height = 190 * scale;
                var canvas = new uint[width * height];
                Array.Fill(canvas, background);
                double x = 16 * scale;
                var advance = glyphs.Draw(canvas, width, Face.Bold, "Dee", x, 36 * scale, 19 * scale, 0, ink);
                glyphs.Draw(canvas, width, Face.Light, "Gee", x + advance, 36 * scale, 19 * scale, 0, ink);
                glyphs.Draw(canvas, width, Face.Regular, "RUNNING", x, 66 * scale, 11 * scale, 0.06, ink);
                glyphs.Draw(canvas, width, Face.Regular, "nightly-backup", x, 96 * scale, 14 * scale, 0, ink);
                glyphs.Draw(canvas, width, Face.Bold, "OPEN BOARD", x, 126 * scale, 12 * scale, 0.08, ink);
                glyphs.Draw(canvas, width, Face.Mono, "12:00:01 backup done, 3 files", x, 156 * scale, 12 * scale, 0, ink);
                files[$"specimen-{theme}@{scale}.png"] = Png.Write(canvas, width, height);
            }
        }
        return files;
    }
}

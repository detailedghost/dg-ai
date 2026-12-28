using Dg.Spikes.Type;

var outputDirectory = args.Length > 0 ? args[0] : "specimen";
Directory.CreateDirectory(outputDirectory);
foreach (var (name, bytes) in SpecimenWriter.Render())
{
    File.WriteAllBytes(Path.Join(outputDirectory, name), bytes);
}

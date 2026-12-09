namespace Dg.Phone.Tests;

internal sealed class PlantedProgram : IDisposable
{
    private readonly string _script;

    public PlantedProgram(string directory)
    {
        Name = $"dg-planted-{Guid.NewGuid():N}";
        _script = Path.Combine(directory, Name);
        Marker = $"{_script}.ran";
        File.WriteAllText(_script, $"#!/bin/sh\ntouch '{Marker}'\n");
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(
                _script,
                UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute
            );
    }

    public string Name { get; }

    public string Marker { get; }

    public bool Ran => File.Exists(Marker);

    public void Dispose()
    {
        File.Delete(_script);
        File.Delete(Marker);
    }
}

internal sealed class WorkingDirectoryScope : IDisposable
{
    private readonly string _previous = Environment.CurrentDirectory;

    public WorkingDirectoryScope(string directory) => Environment.CurrentDirectory = directory;

    public void Dispose() => Environment.CurrentDirectory = _previous;
}

[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class WorkingDirectoryCollection
{
    public const string Name = "process working directory";
}

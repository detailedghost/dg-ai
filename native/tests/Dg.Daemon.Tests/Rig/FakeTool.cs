namespace Dg.Daemon.Tests.Rig;

internal sealed class FakeTool : IDisposable
{
    public FakeTool(string name, string script)
    {
        Directory = System.IO.Directory.CreateTempSubdirectory("dg-fake-tool-").FullName;
        var path = Path.Combine(Directory, name);
        File.WriteAllText(path, script.Replace("$DIR", Directory, StringComparison.Ordinal));
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }

    private static readonly string[] RuntimeLocation = ["DOTNET_ROOT", "DOTNET_ROOT_X64", "DOTNET_ROOT_ARM64"];

    public string Directory { get; }

    public string Argv => Read("argv.txt");

    public string Stdin => Read("stdin.txt");

    public IReadOnlyDictionary<string, string?> Env(string? mode = null)
    {
        var env = new Dictionary<string, string?>(StringComparer.Ordinal) { ["PATH"] = Directory };
        foreach (var name in RuntimeLocation)
        {
            if (Environment.GetEnvironmentVariable(name) is { } value)
                env[name] = value;
        }
        if (mode is not null)
            env["FAKE_MODE"] = mode;
        return env;
    }

    public void Dispose() => System.IO.Directory.Delete(Directory, recursive: true);

    private string Read(string name)
    {
        var path = Path.Combine(Directory, name);
        return File.Exists(path) ? File.ReadAllText(path) : string.Empty;
    }
}

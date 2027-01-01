using System.Runtime.InteropServices;

namespace Dg.Phone.Tests.Direct.Offer;

internal sealed class StderrCapture : IDisposable
{
    private const int Stderr = 2;

    private readonly string _path = Path.Combine(Path.GetTempPath(), $"dg-stderr-{Guid.NewGuid():N}");
    private readonly FileStream _file;
    private readonly int _saved;

    private StderrCapture()
    {
        _file = new FileStream(_path, FileMode.Create, FileAccess.ReadWrite, FileShare.ReadWrite);
        _saved = Dup(Stderr);
        Dup2((int)_file.SafeFileHandle.DangerousGetHandle(), Stderr);
    }

    public static bool IsSupported => OperatingSystem.IsLinux();

    public static StderrCapture Start() => new();

    public string Read()
    {
        _file.Flush();
        using var reader = new FileStream(_path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
        using var text = new StreamReader(reader);
        return text.ReadToEnd();
    }

    public void Dispose()
    {
        Dup2(_saved, Stderr);
        Close(_saved);
        _file.Dispose();
        File.Delete(_path);
    }

    [DllImport("libc", EntryPoint = "dup")]
    private static extern int Dup(int fd);

    [DllImport("libc", EntryPoint = "dup2")]
    private static extern int Dup2(int from, int to);

    [DllImport("libc", EntryPoint = "close")]
    private static extern int Close(int fd);
}

[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class StderrCaptureCollection
{
    public const string Name = "stderr capture";
}

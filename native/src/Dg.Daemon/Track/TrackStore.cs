using Dg.Core.Files;

namespace Dg.Daemon.Track;

internal sealed class TrackLock : IDisposable
{
    private readonly FileStream _stream;

    private TrackLock(FileStream stream) => _stream = stream;

    public static TrackLock? TryAcquire(string path, TimeSpan wait)
    {
        ArgumentNullException.ThrowIfNull(path);
        var deadline = Environment.TickCount64 + (long)wait.TotalMilliseconds;
        while (true)
        {
            try
            {
                return new TrackLock(
                    new FileStream(
                        path,
                        FileMode.OpenOrCreate,
                        FileAccess.ReadWrite,
                        FileShare.None
                    )
                );
            }
            catch (IOException) when (Environment.TickCount64 < deadline)
            {
                Thread.Sleep(50);
            }
            catch (IOException)
            {
                return null;
            }
            catch (UnauthorizedAccessException)
            {
                return null;
            }
        }
    }

    public void Dispose() => _stream.Dispose();
}

public sealed class TrackStore(string directory)
{
    public string Directory { get; } = directory;

    public string FilePath => Path.Combine(Directory, "track.json");

    public string LockPath => Path.Combine(Directory, "track.lock");

    public TrackFile Read()
    {
        if (!File.Exists(FilePath))
            return TrackFile.Empty;
        var bytes = PrivateFile.ReadAllBytes(FilePath);
        if (bytes.Length == 0)
            throw new TrackStateException("track.json is empty");
        return TrackJson.Parse(bytes);
    }

    public void Write(TrackFile file)
    {
        PrivateFile.EnsureDirectory(Directory);
        PrivateFile.WriteAtomic(FilePath, TrackJson.Write(file));
    }

    public async Task<int> WithAsync(
        TimeSpan wait,
        Func<TrackFile, CancellationToken, Task<(TrackFile? Next, int Exit)>> body,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(body);
        PrivateFile.EnsureDirectory(Directory);
        using var held = TrackLock.TryAcquire(LockPath, wait);
        if (held is null)
            return 2;
        var (next, exit) = await body(Read(), cancellationToken).ConfigureAwait(false);
        if (next is not null)
            Write(next);
        return exit;
    }
}

using Dg.Core.Files;

namespace Dg.Daemon.Track;

internal sealed class TrackLock : IDisposable
{
    private readonly FileStream _stream;

    private TrackLock(FileStream stream) => _stream = stream;

    public static Task<TrackLock?> TryAcquireAsync(
        string path,
        TimeSpan wait,
        CancellationToken cancellationToken
    ) => AcquireAsync(path, wait, cancellationToken);

    private static async Task<TrackLock?> AcquireAsync(
        string path,
        TimeSpan wait,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(path);
        var deadline = Environment.TickCount64 + (long)wait.TotalMilliseconds;
        while (true)
        {
            cancellationToken.ThrowIfCancellationRequested();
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
            catch (UnauthorizedAccessException ex)
            {
                throw new TrackStateException(
                    "cannot write the track state directory: " + ex.Message
                );
            }
            catch (IOException) when (Environment.TickCount64 < deadline)
            {
                await Task.Delay(50, cancellationToken).ConfigureAwait(false);
            }
            catch (IOException)
            {
                return null;
            }
        }
    }

    public void Dispose() => _stream.Dispose();
}

public sealed class TrackStore(string directory)
{
    internal static readonly AsyncLocal<Action?> WriteFault = new();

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
        WriteFault.Value?.Invoke();
        PrivateFile.EnsureDirectory(Directory);
        PrivateFile.WriteAtomic(FilePath, TrackJson.Write(file));
    }

    public async Task<int> WithAsync(
        TimeSpan wait,
        Func<
            TrackFile,
            CancellationToken,
            Task<(TrackFile? Next, int Exit, Func<CancellationToken, Task>? Undo)>
        > body,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(body);
        PrivateFile.EnsureDirectory(Directory);
        using var held = await TrackLock
            .TryAcquireAsync(LockPath, wait, cancellationToken)
            .ConfigureAwait(false);
        if (held is null)
            return 2;
        var (next, exit, undo) = await body(Read(), cancellationToken).ConfigureAwait(false);
        if (next is null)
            return exit;
        try
        {
            Write(next);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            if (undo is not null)
                await undo(cancellationToken).ConfigureAwait(false);
            throw new TrackStateException("cannot write track.json: " + ex.Message);
        }
        return exit;
    }
}

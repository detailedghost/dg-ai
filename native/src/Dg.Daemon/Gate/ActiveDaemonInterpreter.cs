using Dg.Core.Files;
using Dg.Daemon.Runtime;
using Dg.Daemon.Serve;
using Dg.Daemon.State;

namespace Dg.Daemon.Gate;

public sealed class ActiveDaemonInterpreter(string? recordPath, TimeProvider time) : IEffectInterpreter, IDisposable
{
    private readonly CancellationTokenSource _stop = new();

    private const int ClaimTries = 3000;
    private static readonly TimeSpan ClaimWait = TimeSpan.FromMilliseconds(100);

    public bool Handles(IDaemonEffect effect) => effect is WriteActiveDaemon or RemoveActiveDaemon;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        switch (effect)
        {
            case WriteActiveDaemon write when recordPath is not null:
                _ = WriteAsync(write, recordPath, poster);
                return null;
            case RemoveActiveDaemon remove:
                _stop.Cancel();
                if (recordPath is not null)
                    Remove(recordPath, remove.InstanceId);
                return new ShutdownStageDone(ShutdownStage.RemoveActiveDaemon);
            default:
                return null;
        }
    }

    public void Dispose()
    {
        _stop.Cancel();
        _stop.Dispose();
    }

    private async Task WriteAsync(WriteActiveDaemon write, string path, IMessagePoster poster)
    {
        try
        {
            var directory = Path.GetDirectoryName(path)!;
            PrivateFile.EnsureDirectory(directory);
            await InstallLock
                .WithAsync(
                    directory,
                    () =>
                    {
                        if (_stop.IsCancellationRequested)
                            return ValueTask.FromResult(0);
                        PrivateFile.WriteAtomic(path, ActiveDaemonFile.Serialize(write.Record));
                        return ValueTask.FromResult(0);
                    },
                    new InstallLockOptions
                    {
                        Tries = ClaimTries,
                        Wait = ClaimWait,
                        Time = time,
                    },
                    _stop.Token
                )
                .ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is OperationCanceledException or ObjectDisposedException)
        {
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            poster.Post(new EffectFailed(write, ex.Message));
        }
    }

    private static void Remove(string path, string instanceId)
    {
        var directory = Path.GetDirectoryName(path)!;
        if (!Directory.Exists(directory))
            return;
        InstallLock.With(
            directory,
            () =>
            {
                if (ActiveDaemonFile.Read(path) is { } current && current.Pid == Environment.ProcessId && current.InstanceId == instanceId)
                    File.Delete(path);
                return 0;
            }
        );
    }
}

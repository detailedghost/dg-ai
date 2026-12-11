using Dg.Core.Paths;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;

namespace Dg.Daemon.Sessions;

public sealed class SessionsInterpreter(string sessionsDir) : IEffectInterpreter
{
    public bool Handles(IDaemonEffect effect) => effect is ResolveCwd or RemoveSessionToken;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        switch (effect)
        {
            case ResolveCwd resolve:
                return new CwdResolved(resolve.RequestId, RealPath.Resolve(resolve.Cwd));
            case RemoveSessionToken remove:
                TryDelete(Path.Combine(sessionsDir, $"{remove.SessionId}.json"));
                return null;
            default:
                return null;
        }
    }

    private static void TryDelete(string path)
    {
        try
        {
            File.Delete(path);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
        }
    }
}

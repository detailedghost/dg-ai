namespace Dg.Daemon.Tests.Rig;

internal sealed class NullPoster : IMessagePoster
{
    public void Post(IDaemonMessage message) { }
}

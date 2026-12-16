using System.Runtime.InteropServices;

namespace Dg.Daemon.Serve;

public interface IShutdownSignals
{
    IDisposable Subscribe(Action<string> onSignal);
}

public sealed class PosixShutdownSignals : IShutdownSignals
{
    public IDisposable Subscribe(Action<string> onSignal)
    {
        ArgumentNullException.ThrowIfNull(onSignal);
        return new Registrations(
            PosixSignalRegistration.Create(PosixSignal.SIGTERM, context => Raise(context, "SIGTERM", onSignal)),
            PosixSignalRegistration.Create(PosixSignal.SIGINT, context => Raise(context, "SIGINT", onSignal))
        );
    }

    private static void Raise(PosixSignalContext context, string name, Action<string> onSignal)
    {
        context.Cancel = true;
        onSignal(name);
    }

    private sealed class Registrations(IDisposable first, IDisposable second) : IDisposable
    {
        public void Dispose()
        {
            first.Dispose();
            second.Dispose();
        }
    }
}

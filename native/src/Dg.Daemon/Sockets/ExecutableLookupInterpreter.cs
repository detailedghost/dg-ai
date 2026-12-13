using Dg.Core.Process;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;

namespace Dg.Daemon.Sockets;

/// <summary>Resolves argv[0] on <paramref name="path"/>, or on the process PATH of the moment when it is null.</summary>
public sealed class ExecutableLookupInterpreter(string? path) : IEffectInterpreter
{
    public bool Handles(IDaemonEffect effect) => effect is LookupExecutables;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        var lookup = (LookupExecutables)effect;
        var search = path ?? Environment.GetEnvironmentVariable("PATH");
        var results = new ExecutableLookupResult[lookup.Executables.Count];
        for (var i = 0; i < results.Length; i++)
            results[i] = ExecutableCheck.Lookup(lookup.Executables[i], search);
        return new ExecutablesLookedUp(results);
    }
}

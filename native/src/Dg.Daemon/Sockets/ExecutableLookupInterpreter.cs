using Dg.Core.Process;
using Dg.Daemon.Dispatch;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;

namespace Dg.Daemon.Sockets;

/// <summary>Resolves argv[0] on <paramref name="path"/>, or on the process PATH of the moment when it is null.</summary>
public sealed class ExecutableLookupInterpreter(string? path) : IEffectInterpreter
{
    public bool Handles(IDaemonEffect effect) => effect is LookupExecutables or CheckDispatchLaunch;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        var search = path ?? Environment.GetEnvironmentVariable("PATH");
        if (effect is CheckDispatchLaunch launch)
            return new DispatchLaunchChecked(Directory.Exists(launch.Cwd), ExecutableCheck.Lookup(launch.Executable, search), DaemonEnvironment());
        var lookup = (LookupExecutables)effect;
        var results = new ExecutableLookupResult[lookup.Executables.Count];
        for (var i = 0; i < results.Length; i++)
            results[i] = ExecutableCheck.Lookup(lookup.Executables[i], search);
        return new ExecutablesLookedUp(results);
    }

    private static Dictionary<string, string> DaemonEnvironment()
    {
        var windows = OperatingSystem.IsWindows();
        var daemon = new Dictionary<string, string?>(windows ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);
        foreach (System.Collections.DictionaryEntry entry in Environment.GetEnvironmentVariables())
        {
            if (entry.Key is string name)
                daemon[name] = entry.Value as string;
        }
        return EnvAllowlist.BuildAllowedEnv(daemon, windows);
    }
}

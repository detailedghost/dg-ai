using Dg.Core.Daemon;
using Dg.Core.Output;
using Dg.Core.Paths;
using Dg.Core.Process;
using Dg.Daemon.Autostart;
using Dg.Core.Cli;

namespace Dg.Daemon.Commands;

/// <summary>The handlers of the lifecycle verbs, keyed by the space-joined command path.</summary>
public static class LifecycleVerbs
{
    public static IReadOnlyDictionary<string, IVerbHandler> Create(LifecycleHost host)
    {
        ArgumentNullException.ThrowIfNull(host);
        return Create(() => host, host.Output);
    }

    /// <summary>Builds the host only when a verb other than completion runs.</summary>
    public static Dictionary<string, IVerbHandler> Create(Func<LifecycleHost> host, OutputWriter output)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(output);
        return new Dictionary<string, IVerbHandler>(StringComparer.Ordinal)
        {
            ["status"] = new Verb((_, ct) => StatusVerb.RunAsync(host(), ct)),
            ["start"] = new Verb((parsed, ct) => StartVerb.RunAsync(host(), Flag(parsed, "json"), ct)),
            ["stop"] = new Verb((parsed, ct) => StopVerb.RunAsync(host(), Flag(parsed, "force"), ct)),
            ["restart"] = new Verb((parsed, ct) => StopVerb.RestartAsync(host(), Flag(parsed, "force"), ct)),
            ["autostart install"] = new Verb((_, ct) => AutostartVerb.InstallVerbAsync(host(), ct)),
            ["autostart remove"] = new Verb((_, ct) => AutostartVerb.RemoveVerbAsync(host(), ct)),
            ["autostart status"] = new Verb((parsed, _) => ValueTask.FromResult(AutostartVerb.Status(host(), Flag(parsed, "json")))),
            ["origin show"] = new Verb((_, _) => ValueTask.FromResult(OriginVerb.Show(host()))),
            ["origin clear"] = new Verb((_, _) => ValueTask.FromResult(OriginVerb.Clear(host()))),
            ["sessions clear"] = new Verb((_, ct) => SessionsVerb.ClearAsync(host(), ct)),
            ["settings"] = new Verb((_, ct) => SettingsVerb.RunAsync(host(), ct)),
            ["completion"] = new Verb((parsed, _) => ValueTask.FromResult(CompletionVerb.Run(output, parsed.Arguments[0]))),
        };
    }

    /// <summary>The host of a real dg process.</summary>
    public static LifecycleHost System(IReadOnlyDictionary<string, string?> env, OutputWriter output, OutputWriter error)
    {
        ArgumentNullException.ThrowIfNull(env);
        return new LifecycleHost
        {
            Paths = DgPaths.Resolve(DgPathSeams.Current(env)).GetOrThrow(),
            Env = env,
            Output = output,
            Error = error,
            Platform = PlatformName(),
            HomeDir = HomeDir(env),
            Uid = CurrentUser.Uid,
            Control = SystemProcessControl.Instance,
            Runner = new SystemAutostartRunner(env),
            Identify = LegacyDaemonIdentity.Identify,
            Time = TimeProvider.System,
            StartDetached = ProcessLauncher.StartDetached,
            Timeouts = LifecycleTimeouts.Default,
            SelfPath = Environment.ProcessPath ?? throw new InvalidOperationException("the path of the running dg is unknown"),
        };
    }

    private static bool Flag(CliResult.Matched parsed, string name) => parsed.Options.TryGetValue(name, out var value) && value.Value is true;

    private static string PlatformName() =>
        OperatingSystem.IsWindows() ? "win32"
        : OperatingSystem.IsMacOS() ? "darwin"
        : OperatingSystem.IsLinux() ? "linux"
        : OperatingSystem.IsFreeBSD() ? "freebsd"
        : "unknown";

    private static string HomeDir(IReadOnlyDictionary<string, string?> env)
    {
        var key = OperatingSystem.IsWindows() ? "USERPROFILE" : "HOME";
        return env.TryGetValue(key, out var home) && !string.IsNullOrEmpty(home)
            ? home
            : Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    }

    private sealed class Verb(Func<CliResult.Matched, CancellationToken, ValueTask<int>> run) : IVerbHandler
    {
        public ValueTask<int> RunAsync(CliResult.Matched parsed, CancellationToken ct) => run(parsed, ct);
    }
}

using Dg.Core.Daemon;
using Dg.Core.Files;
using Dg.Daemon.Autostart;
using Dg.Daemon.Errors;
using Dg.Daemon.Serve;

namespace Dg.Daemon.Commands;

public abstract record AutostartOutcome
{
    private AutostartOutcome() { }

    public sealed record Installed(AutostartKind Kind) : AutostartOutcome;

    public sealed record Unmanaged(string Reason, bool LoginTask) : AutostartOutcome;
}

/// <summary>Port of commands/autostart.ts for the dg daemon unit.</summary>
public static class AutostartVerb
{
    private const string HandOver = "a daemon is already running outside the service manager; run dg daemon restart to hand it over";
    private const string StopFirst = "hint: run dg daemon stop first; the service manager has a shorter stop limit";
    private const string InstallPrefix = "autostart install: ";

    public static async ValueTask<int> InstallVerbAsync(LifecycleHost host, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        var wasInstalled = LoginUnit.Installed(host) is not null;
        var wasLive = await LoginUnit.DaemonIsLiveAsync(host, ct).ConfigureAwait(false);
        var outcome = await WrapAsync(() => InstallAsync(host, ct)).ConfigureAwait(false);
        if (outcome is AutostartOutcome.Installed installed)
        {
            host.Say($"autostart installed ({AutostartKinds.Name(installed.Kind)}): the dg daemon starts at login");
            if (wasLive && !wasInstalled)
                host.Say(HandOver);
            return 0;
        }
        var unmanaged = (AutostartOutcome.Unmanaged)outcome;
        await WrapAsync(() => StartVerb.StartAsync(host, ct)).ConfigureAwait(false);
        host.Say(
            unmanaged.LoginTask
                ? $"autostart installed (wsl task): no systemd ({unmanaged.Reason}); the dg daemon starts at Windows login and now runs"
                : $"autostart unavailable: no systemd ({unmanaged.Reason}); the dg daemon now runs for this session only"
        );
        return 0;
    }

    public static async ValueTask<int> RemoveVerbAsync(LifecycleHost host, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        var distro = WslDistro(host);
        var xml = LoginUnit.WslTaskXmlPath(host);
        var hasWslTask = distro is not null && File.Exists(xml);
        if (LoginUnit.Installed(host) is not null && await LoginUnit.DaemonIsLiveAsync(host, ct).ConfigureAwait(false))
            host.Say(StopFirst);
        NoteTaskEnd(host);
        var removed = await RemoveUnitAsync(host, ct).ConfigureAwait(false);
        if (distro is not null && IsValidDistro(distro) && (removed || hasWslTask))
        {
            await host.Runner.RunAsync(["schtasks.exe", "/Delete", "/TN", WslTaskName(distro), "/F"], ct).ConfigureAwait(false);
            File.Delete(xml);
        }
        host.Say(removed ? "autostart removed" : "autostart: not installed");
        return 0;
    }

    public static int Status(LifecycleHost host, bool json)
    {
        ArgumentNullException.ThrowIfNull(host);
        var kind = LoginUnit.Installed(host);
        bool? wslTask = WslDistro(host) is null ? null : File.Exists(LoginUnit.WslTaskXmlPath(host));
        if (json)
        {
            var kindText = kind is { } found ? $"\"{AutostartKinds.Name(found)}\"" : "null";
            var task = wslTask is { } exists ? $",\"wslTask\":{(exists ? "true" : "false")}" : "";
            host.Say($"{{\"installed\":{(kind is null ? "false" : "true")},\"kind\":{kindText}{task}}}");
            return 0;
        }
        host.Say(kind is { } named ? $"autostart: installed ({AutostartKinds.Name(named)})" : "autostart: not installed");
        if (wslTask is { } installed)
            host.Say($"wsl task: {(installed ? "installed" : "not installed")}");
        return 0;
    }

    /// <summary>Port of installDaemonAutostart: installs the login unit without printing.</summary>
    public static async Task<AutostartOutcome> InstallAsync(LifecycleHost host, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        if (host.Platform == "win32" && host.EnvValue("DG_HOME") is not null)
            throw new DaemonCliException("a scheduled task cannot pass DG_HOME; unset DG_HOME, then run the command again");
        if (host.Platform is not ("linux" or "darwin" or "win32"))
            throw new DaemonCliException($"unsupported platform \"{host.Platform}\"");
        var spec = DaemonSpec(host);
        if (!File.Exists(spec.Argv[0]))
            throw new DaemonCliException($"{spec.Argv[0]} is missing; install dg first");
        var distro = WslDistro(host);
        if (distro is not null && !IsValidDistro(distro))
            throw new DaemonCliException($"WSL_DISTRO_NAME \"{distro}\" is not valid");
        if (LoginUnit.Current(host, spec) is { } current and (AutostartKind.Launchd or AutostartKind.Task) && await LoginUnit.DaemonIsLiveAsync(host, ct).ConfigureAwait(false))
            return new AutostartOutcome.Installed(current);
        PrivateFile.EnsureDirectory(host.Paths.LogDir);
        NoteTaskEnd(host);
        var outcome = await InstallUnitAsync(host, spec, ct).ConfigureAwait(false);
        if (outcome is AutostartOutcome.Unmanaged unmanaged)
        {
            if (host.Platform != "linux")
                throw new DaemonCliException(unmanaged.Reason);
            return await InstallUnmanagedAsync(host, spec, distro, unmanaged.Reason, ct).ConfigureAwait(false);
        }
        if (outcome is not AutostartOutcome.Installed { Kind: AutostartKind.Systemd })
            return outcome;
        try
        {
            await EnableLingerAsync(host, ct).ConfigureAwait(false);
            if (distro is not null)
                await RegisterWslTaskAsync(host, spec, distro, true, ct).ConfigureAwait(false);
        }
        catch (Exception failure) when (failure is InvalidOperationException or IOException or UnauthorizedAccessException)
        {
            await RemoveUnitAsync(host, ct).ConfigureAwait(false);
            File.Delete(LoginUnit.WslTaskXmlPath(host));
            throw new DaemonCliException(failure.Message);
        }
        return outcome;
    }

    private static AutostartSpec DaemonSpec(LifecycleHost host) =>
        new()
        {
            Name = LoginUnit.Name,
            Argv = [ProgramPath(host), "daemon", "serve"],
            DgHome = host.EnvValue("DG_HOME") is null ? null : host.Paths.LegacyHome,
            LogPath = Path.Combine(host.Paths.LogDir, "dg-daemon-autostart.log"),
            RestartPreventExitStatus =
            [
                DaemonExitCodes.WslNatNetworking,
                DaemonExitCodes.KeychainUnreachable,
                DaemonExitCodes.LayoutBlocked,
            ],
            GaveUpArgv = [ProgramPath(host), "daemon", RunMark.NoticeCommand, RunMark.GaveUp],
        };

    private static string ProgramPath(LifecycleHost host) =>
        Path.Combine(host.Paths.DataDir, "bin", "current", host.Platform == "win32" ? "dg.exe" : "dg");

    /// <summary>schtasks /End kills the daemon of the task, and that is not a crash.</summary>
    private static void NoteTaskEnd(LifecycleHost host)
    {
        if (LoginUnit.Installed(host) == AutostartKind.Task && PidFile.Read(host.Paths.PidPath) is { } handle && ProcessSignals.IsAlive(handle.Pid, host.Control))
            RunMark.Forget(host.Paths.DaemonDir, (int)handle.Pid);
    }

    private static async Task<T> WrapAsync<T>(Func<Task<T>> body)
    {
        try
        {
            return await body().ConfigureAwait(false);
        }
        catch (DaemonCliException failure)
        {
            throw new DaemonCliException(InstallPrefix + failure.Message);
        }
    }

    private static string? WslDistro(LifecycleHost host) =>
        host.Platform == "linux" && host.Env.TryGetValue("WSL_DISTRO_NAME", out var distro) ? distro : null;

    private static string WslTaskName(string distro) => $"dg-daemon-wsl-{distro}";

    private static bool IsValidDistro(string distro)
    {
        static bool Allowed(char c) => char.IsAsciiLetterOrDigit(c) || c is '.' or '_';
        if (distro.Length == 0 || !Allowed(distro[0]))
            return false;
        foreach (var c in distro.AsSpan(1))
        {
            if (!Allowed(c) && c != '-')
                return false;
        }
        return true;
    }

    private static async Task<AutostartOutcome> InstallUnitAsync(LifecycleHost host, AutostartSpec spec, CancellationToken ct)
    {
        var (kind, path) = LoginUnit.Location(host)!.Value;
        var xdg = LoginUnit.Xdg(host);
        AssertNoControlCharacters(spec, xdg);
        LoginUnit.WriteFile(path, LoginUnit.Payload(kind, spec, xdg));
        switch (kind)
        {
            case AutostartKind.Systemd:
                var unit = AutostartCommands.SystemdUnitName(spec.Name);
                var reload = await host.Runner.RunAsync(["systemctl", "--user", "daemon-reload"], ct).ConfigureAwait(false);
                if (reload.Code != 0)
                    return Unavailable(path, LoginUnit.FirstLine(reload.Stderr), "systemctl --user daemon-reload failed");
                var enable = await host.Runner.RunAsync(["systemctl", "--user", "enable", "--now", unit], ct).ConfigureAwait(false);
                if (enable.Code != 0)
                {
                    File.Delete(path);
                    throw new DaemonCliException($"systemctl --user enable --now {unit} failed: {Detail(enable)}");
                }
                return new AutostartOutcome.Installed(kind);
            case AutostartKind.Launchd:
                await host.Runner.RunAsync(AutostartCommands.Remove(kind, host.Uid, spec.Name)[0], ct).ConfigureAwait(false);
                var bootstrap = await host.Runner.RunAsync(["launchctl", "bootstrap", AutostartCommands.Gui(host.Uid), path], ct).ConfigureAwait(false);
                return bootstrap.Code != 0
                    ? Unavailable(path, LoginUnit.FirstLine(bootstrap.Stderr), "launchctl bootstrap failed")
                    : new AutostartOutcome.Installed(kind);
            default:
                await host.Runner.RunAsync(["schtasks", "/End", "/TN", spec.Name], ct).ConfigureAwait(false);
                var create = await host.Runner.RunAsync(["schtasks", "/Create", "/TN", spec.Name, "/XML", path, "/F"], ct).ConfigureAwait(false);
                if (create.Code != 0)
                    return Unavailable(path, LoginUnit.FirstLine(create.Stderr), "schtasks /Create failed");
                var run = await host.Runner.RunAsync(["schtasks", "/Run", "/TN", spec.Name], ct).ConfigureAwait(false);
                if (run.Code != 0)
                {
                    var deleted = await host.Runner.RunAsync(["schtasks", "/Delete", "/TN", spec.Name, "/F"], ct).ConfigureAwait(false);
                    if (deleted.Code == 0)
                        File.Delete(path);
                    throw new DaemonCliException($"schtasks /Run /TN {spec.Name} failed: {Detail(run)}");
                }
                return new AutostartOutcome.Installed(kind);
        }
    }

    private static AutostartOutcome.Unmanaged Unavailable(string path, string reason, string fallback)
    {
        File.Delete(path);
        return new AutostartOutcome.Unmanaged(reason.Length > 0 ? reason : fallback, false);
    }

    private static string Detail(RunResult result) =>
        LoginUnit.FirstLine(result.Stderr) is { Length: > 0 } line ? line : LoginUnit.FirstLine(result.Stdout);

    private static void AssertNoControlCharacters(AutostartSpec spec, IReadOnlyDictionary<string, string> xdg)
    {
        var values = new List<(string Label, string Value)>();
        if (!string.IsNullOrEmpty(spec.DgHome))
            values.Add(("DG_HOME", spec.DgHome));
        foreach (var (key, value) in xdg)
            values.Add((key, value));
        for (var i = 0; i < spec.Argv.Count; i++)
            values.Add(($"argument {i.ToString(System.Globalization.CultureInfo.InvariantCulture)}", spec.Argv[i]));
        foreach (var (label, value) in values)
        {
            if (value.AsSpan().IndexOfAnyInRange('\u0000', '\u001f') >= 0 || value.Contains('\u007f', StringComparison.Ordinal))
                throw new DaemonCliException($"{label} holds a control character; fix it and run the command again");
        }
    }

    private static async Task<AutostartOutcome> InstallUnmanagedAsync(LifecycleHost host, AutostartSpec spec, string? distro, string reason, CancellationToken ct)
    {
        if (distro is null)
            return new AutostartOutcome.Unmanaged(reason, false);
        try
        {
            await RegisterWslTaskAsync(host, spec, distro, false, ct).ConfigureAwait(false);
        }
        catch (Exception failure) when (failure is InvalidOperationException or IOException or UnauthorizedAccessException)
        {
            File.Delete(LoginUnit.WslTaskXmlPath(host));
            throw new DaemonCliException(failure.Message);
        }
        return new AutostartOutcome.Unmanaged(reason, true);
    }

    private static async Task EnableLingerAsync(LifecycleHost host, CancellationToken ct)
    {
        var linger = await host.Runner.RunAsync(["loginctl", "enable-linger"], ct).ConfigureAwait(false);
        if (linger.Code != 0)
            throw new InvalidOperationException($"loginctl enable-linger failed: {LoginUnit.FirstLine(linger.Stderr)}");
    }

    private static async Task RegisterWslTaskAsync(LifecycleHost host, AutostartSpec spec, string distro, bool managed, CancellationToken ct)
    {
        var xmlPath = LoginUnit.WslTaskXmlPath(host);
        var task = new AutostartSpec
        {
            Name = LoginUnit.Name,
            Argv = WslTaskArgv(host, spec, distro, managed),
            LogPath = Path.Combine(host.Paths.LogDir, "dg-daemon-autostart.log"),
        };
        LoginUnit.WriteFile(xmlPath, AutostartUnits.WindowsTaskXmlBytes(task));
        var converted = await host.Runner.RunAsync(["wslpath", "-w", xmlPath], ct).ConfigureAwait(false);
        if (converted.Code != 0)
            throw new InvalidOperationException($"wslpath -w {xmlPath} failed: {LoginUnit.FirstLine(converted.Stderr)}");
        string[] create = ["schtasks.exe", "/Create", "/TN", WslTaskName(distro), "/XML", Dg.Core.Json.JsWhiteSpace.Trim(converted.Stdout), "/F"];
        var created = await host.Runner.RunAsync(create, ct).ConfigureAwait(false);
        if (created.Code != 0)
            throw new InvalidOperationException($"{string.Join(' ', create)} failed: {LoginUnit.FirstLine(created.Stderr)}");
    }

    private static List<string> WslTaskArgv(LifecycleHost host, AutostartSpec spec, string distro, bool managed)
    {
        List<string> argv = ["wsl.exe", "-d", distro, "--exec"];
        if (managed)
            return [.. argv, "sleep", "infinity"];
        var assignments = new List<string>();
        if (!string.IsNullOrEmpty(spec.DgHome))
            assignments.Add($"DG_HOME={spec.DgHome}");
        foreach (var (key, value) in LoginUnit.Xdg(host))
            assignments.Add($"{key}={value}");
        if (assignments.Count > 0)
            argv.AddRange(["env", .. assignments]);
        argv.AddRange(spec.Argv);
        return argv;
    }

    private static async Task<bool> RemoveUnitAsync(LifecycleHost host, CancellationToken ct)
    {
        if (LoginUnit.Location(host) is not { } location || !File.Exists(location.Path))
            return false;
        foreach (var argv in AutostartCommands.Remove(location.Kind, host.Uid, LoginUnit.Name))
            await host.Runner.RunAsync(argv, ct).ConfigureAwait(false);
        File.Delete(location.Path);
        return true;
    }
}

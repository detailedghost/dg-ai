using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Dg.Core.Paths;
using Dg.Parity.Tests.Harness;

namespace Dg.Parity.Tests.Daemon;

internal sealed class NativeHome : IDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(60);
    private readonly List<RunningDaemon> _started = [];

    public Dictionary<string, string?> Extra { get; } = new(StringComparer.Ordinal);

    public bool GateUnpinned { get; set; }

    public NativeHome(bool withCore = true, bool unfenced = false)
    {
        Root = Directory.CreateTempSubdirectory("dg-native-home-").FullName;
        Unfenced = unfenced;
        foreach (var sub in new[] { "user", "dg", "run", "bin", "install", "keychain" })
            Directory.CreateDirectory(Path.Combine(Root, sub));
        Install = CopyInstall(FrontDoorHost.Shared.WithCore, Path.Combine(Root, "install"));
        var core = Path.Combine(Path.GetDirectoryName(Install)!, "dg-core");
        if (withCore)
            WriteShim(core);
        else
            File.Delete(core);
        foreach (var tool in new[] { "systemctl", "launchctl", "loginctl" })
            WriteExecutable(Path.Combine(Root, "bin", tool), "#!/bin/sh\nexit 0\n");
        WriteExecutable(Path.Combine(Root, "bin", "secret-tool"), SecretTool);
    }

    private const string SecretTool = """
        #!/bin/sh
        dir="$DG_FAKE_KEYCHAIN"
        case "$1" in
          lookup) f="$dir/$5"; if [ -f "$f" ]; then cat "$f"; exit 0; fi; exit 1 ;;
          store) f="$dir/$7"; cat > "$f"; exit 0 ;;
          clear) rm -f "$dir/$5"; exit 0 ;;
        esac
        exit 1
        """;

    public string Root { get; }

    public bool Unfenced { get; }

    public string Install { get; }

    public string UserHome => Path.Combine(Root, "user");

    public string DgHome => Path.Combine(Root, "dg");

    public string KeychainDir => Path.Combine(Root, "keychain");

    public string ShimLog => Path.Combine(Root, "shim.log");

    public DgPaths Paths => DgPaths.Resolve(DgPathSeams.Current(Env(0))).GetOrThrow();

    public IReadOnlyList<string> ShimCalls => File.Exists(ShimLog) ? File.ReadAllLines(ShimLog) : [];

    public string StampPath => Path.Combine(Paths.DaemonDir, "native-prestart.json");

    public static int FreePort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }

    public Dictionary<string, string?> Env(int port, string? dgHome = null, string keySource = "file")
    {
        var env = new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["HOME"] = UserHome,
            ["USERPROFILE"] = UserHome,
            ["DG_HOME"] = dgHome ?? DgHome,
            ["XDG_CONFIG_HOME"] = Path.Combine(UserHome, ".config"),
            ["XDG_DATA_HOME"] = Path.Combine(UserHome, ".local", "share"),
            ["XDG_STATE_HOME"] = Path.Combine(UserHome, ".local", "state"),
            ["XDG_CACHE_HOME"] = Path.Combine(UserHome, ".cache"),
            ["XDG_RUNTIME_DIR"] = Path.Combine(Root, "run"),
            ["DG_KEY_SOURCE"] = keySource,
            ["DG_AUTOSTART"] = "0",
            ["DG_DAEMON_NATIVE"] = "1",
            ["DG_PORT"] = port.ToString(System.Globalization.CultureInfo.InvariantCulture),
            ["DG_SHIM_LOG"] = ShimLog,
            ["DG_PARITY_BUN"] = FrontDoorHost.Shared.Bun,
            ["DG_PARITY_ENTRY"] = Path.Combine(FrontDoorHost.Shared.RepoRoot, "pkg", "dg", "src", "index.ts"),
            ["DG_FAKE_KEYCHAIN"] = KeychainDir,
            ["PATH"] = $"{Path.Combine(Root, "bin")}{Path.PathSeparator}{Environment.GetEnvironmentVariable("PATH")}",
            ["DOTNET_ROOT"] = FrontDoorHost.Shared.DotnetRoot,
            ["DOTNET_EnableDiagnostics"] = "0",
        };
        if (!GateUnpinned)
            env["DG_DB_MIGRATE"] = "0";
        if (!Unfenced)
            env["DG_PATH_FENCE"] = Root;
        foreach (var (key, value) in Extra)
            env[key] = value;
        return env;
    }

    public void WriteStamp(string version, int schema)
    {
        Directory.CreateDirectory(Paths.DaemonDir);
        File.WriteAllText(StampPath, $"{{\"version\":\"{version}\",\"schema\":{schema}}}");
    }

    public RunningDaemon Start(int port, string? dgHome = null, string keySource = "file")
    {
        var daemon = RunningDaemon.Spawn(Install, Env(port, dgHome, keySource), port);
        _started.Add(daemon);
        return daemon;
    }

    public async Task<string> BunAsync(params string[] args)
    {
        var info = new ProcessStartInfo(FrontDoorHost.Shared.Bun)
        {
            WorkingDirectory = Path.Combine(FrontDoorHost.Shared.RepoRoot, "pkg", "dg-daemon"),
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        info.ArgumentList.Add("run");
        info.ArgumentList.Add(Path.Combine("__tests__", "fixtures", "legacy-homes", "homes.ts"));
        foreach (var arg in args)
            info.ArgumentList.Add(arg);
        info.Environment.Clear();
        foreach (var (key, value) in Env(0))
            if (value is not null)
                info.Environment[key] = value;
        using var process = Process.Start(info)!;
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        await process.WaitForExitAsync().WaitAsync(Limit);
        return process.ExitCode == 0 ? await stdout : throw new InvalidOperationException($"homes.ts {string.Join(' ', args)} exited {process.ExitCode}: {await stderr}");
    }

    public async Task BuildAsync(string name) => await BunAsync(name, DgHome);

    public async Task<JsonElement> DescribeAsync(string? keychainDir = null) =>
        JsonDocument.Parse(await BunAsync(keychainDir is null ? new[] { "describe", DgHome } : new[] { "describe", DgHome, keychainDir })).RootElement.Clone();

    public void Dispose()
    {
        foreach (var daemon in _started)
            daemon.Dispose();
        Directory.Delete(Root, recursive: true);
    }

    private static string CopyInstall(string front, string target)
    {
        var source = Path.GetDirectoryName(front)!;
        foreach (var file in Directory.GetFiles(source, "*", SearchOption.AllDirectories))
        {
            var destination = Path.Combine(target, Path.GetRelativePath(source, file));
            Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
            File.Copy(file, destination, overwrite: true);
        }
        return Path.Combine(target, Path.GetFileName(front));
    }

    private static void WriteShim(string path) =>
        WriteExecutable(path, "#!/bin/sh\nprintf '%s %s\\n' \"$1\" \"$2\" >> \"$DG_SHIM_LOG\"\nexec \"$DG_PARITY_BUN\" \"$DG_PARITY_ENTRY\" \"$@\"\n");

    private static void WriteExecutable(string path, string text)
    {
        File.WriteAllText(path, text);
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }
}

internal sealed class RunningDaemon : IDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(60);
    private readonly Process _process;
    private readonly StringBuilder _stderr = new();

    private RunningDaemon(Process process, int port, string install)
    {
        _process = process;
        Port = port;
        Install = install;
        process.ErrorDataReceived += (_, e) =>
        {
            if (e.Data is not null)
                lock (_stderr)
                    _stderr.AppendLine(e.Data);
        };
        process.OutputDataReceived += (_, _) => { };
        process.BeginErrorReadLine();
        process.BeginOutputReadLine();
    }

    public int Port { get; }

    public string Install { get; }

    public int ProcessId => _process.Id;

    public bool HasExited => _process.HasExited;

    public string Stderr
    {
        get
        {
            lock (_stderr)
                return _stderr.ToString();
        }
    }

    public static RunningDaemon Spawn(string dg, IReadOnlyDictionary<string, string?> env, int port)
    {
        var info = new ProcessStartInfo(dg)
        {
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            WorkingDirectory = Path.GetDirectoryName(dg)!,
        };
        info.ArgumentList.Add("daemon");
        info.ArgumentList.Add("serve");
        info.Environment.Clear();
        foreach (var (key, value) in env)
            if (value is not null)
                info.Environment[key] = value;
        var process = Process.Start(info) ?? throw new InvalidOperationException($"{dg} did not start");
        return new RunningDaemon(process, port, dg);
    }

    public async Task<int> ExitAsync() => await WaitExitAsync();

    private async Task<int> WaitExitAsync()
    {
        await _process.WaitForExitAsync().WaitAsync(Limit);
        _process.WaitForExit();
        return _process.ExitCode;
    }

    public async Task<JsonElement> WaitForPidFileAsync(string pidPath)
    {
        using var cts = new CancellationTokenSource(Limit);
        while (true)
        {
            if (File.Exists(pidPath))
            {
                try
                {
                    using var doc = JsonDocument.Parse(File.ReadAllText(pidPath));
                    return doc.RootElement.Clone();
                }
                catch (JsonException) { }
                catch (IOException) { }
            }
            if (_process.HasExited)
                throw new InvalidOperationException($"dg daemon serve exited {_process.ExitCode} before it wrote a pid file: {Stderr}");
            await Task.Delay(50, cts.Token);
        }
    }

    public async Task<int> StopAsync()
    {
        if (_process.HasExited)
            return _process.ExitCode;
        using var kill = Process.Start("kill", ["-TERM", _process.Id.ToString(System.Globalization.CultureInfo.InvariantCulture)]);
        kill!.WaitForExit();
        return await WaitExitAsync();
    }

    public string ExePath() => File.ResolveLinkTarget($"/proc/{_process.Id}/exe", returnFinalTarget: true)?.FullName ?? "";

    public void Dispose()
    {
        if (!_process.HasExited)
            _process.Kill(entireProcessTree: true);
        _process.Dispose();
    }
}

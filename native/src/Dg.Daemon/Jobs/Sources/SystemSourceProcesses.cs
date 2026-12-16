using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Dg.Core.Process;
using Dg.Daemon.Commands.Job;

namespace Dg.Daemon.Jobs;

/// <summary>Starts git and builds, each live in the registry until it exits; off a terminal each child leads its own process group.</summary>
public sealed partial class SystemSourceProcesses(ChildRegistry registry, bool stdinTerminal) : ISourceProcesses
{
    public static readonly TimeSpan KillGrace = TimeSpan.FromMilliseconds(1000);
    public static readonly TimeSpan KillProbe = TimeSpan.FromMilliseconds(50);

    private const int SigTerm = 15;
    private const int SigKill = 9;
    private static readonly UTF8Encoding Utf8 = new(false);

    public SystemSourceProcesses(ChildRegistry registry)
        : this(registry, !Console.IsInputRedirected) { }

    public bool Grouped => OperatingSystem.IsWindows() || !stdinTerminal;

    public async ValueTask<GitResult> RunGitAsync(ProcessStart start, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(start);
        if (!Grouped)
        {
            using var process = Launch(start);
            var handle = new CallerHandle(process);
            using var child = registry.Add(handle);
            var stdout = process.StandardOutput.ReadToEndAsync(ct);
            var stderr = process.StandardError.ReadToEndAsync(ct);
            await handle.Exited.WaitAsync(ct).ConfigureAwait(false);
            return new GitResult(process.ExitCode, await stdout.ConfigureAwait(false), await stderr.ConfigureAwait(false));
        }
        using var group = ProcessLauncher.StartGroup(start);
        var leader = new GroupHandle(group);
        using var entry = registry.Add(leader);
        using var outReader = new StreamReader(group.Stdout, Utf8);
        using var errReader = new StreamReader(group.Stderr, Utf8);
        var output = outReader.ReadToEndAsync(ct);
        var error = errReader.ReadToEndAsync(ct);
        var code = await leader.Code.WaitAsync(ct).ConfigureAwait(false);
        return new GitResult(code, await output.ConfigureAwait(false), await error.ConfigureAwait(false));
    }

    public async ValueTask<int> RunBuildAsync(ProcessStart start, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(start);
        if (!Grouped)
        {
            using var process = Launch(start);
            var handle = new CallerHandle(process);
            using var child = registry.Add(handle);
            await handle.Exited.WaitAsync(ct).ConfigureAwait(false);
            return process.ExitCode;
        }
        using var group = ProcessLauncher.StartGroup(start);
        var leader = new GroupHandle(group);
        using var entry = registry.Add(leader);
        return await leader.Code.WaitAsync(ct).ConfigureAwait(false);
    }

    private static Process Launch(ProcessStart start)
    {
        var info = new ProcessStartInfo(start.Program)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = start.Stdin != StdinMode.Inherit,
            RedirectStandardOutput = start.Stdout != OutputMode.Inherit,
            RedirectStandardError = start.Stderr != OutputMode.Inherit,
        };
        if (info.RedirectStandardOutput)
            info.StandardOutputEncoding = Utf8;
        if (info.RedirectStandardError)
            info.StandardErrorEncoding = Utf8;
        if (start.Cwd is { } cwd)
            info.WorkingDirectory = cwd;
        foreach (var argument in start.Arguments)
            info.ArgumentList.Add(argument);
        if (start.Environment is { } environment)
        {
            info.Environment.Clear();
            foreach (var (key, value) in environment)
            {
                if (value is not null)
                    info.Environment[key] = value;
            }
        }
        var process = Process.Start(info) ?? throw new InvalidOperationException($"cannot start {start.Program}");
        if (info.RedirectStandardInput)
            process.StandardInput.Close();
        return process;
    }

    private sealed class GroupHandle(ChildProcess child) : IChildHandle
    {
        public Task<int> Code { get; } = child.WaitForExitAsync(CancellationToken.None);

        public Task Exited => Code;

        public void Kill() => ProcessLauncher.KillTree(child.Pid, KillGrace, KillProbe);
    }

    private sealed partial class CallerHandle(Process process) : IChildHandle
    {
        public Task Exited { get; } = process.WaitForExitAsync();

        public void Kill()
        {
            if (process.HasExited || Signal(process.Id, SigTerm) != 0)
                return;
            var clock = Stopwatch.StartNew();
            while (clock.Elapsed < KillGrace)
            {
                if (process.WaitForExit(KillProbe))
                    return;
            }
            if (Signal(process.Id, SigKill) == 0)
                process.WaitForExit(KillGrace);
        }

        [LibraryImport("libc", EntryPoint = "kill", SetLastError = true)]
        private static partial int Signal(int pid, int signal);
    }
}

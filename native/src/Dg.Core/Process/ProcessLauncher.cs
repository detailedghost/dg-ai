using System.Diagnostics;
using System.Text;
using Dg.Core.Paths;

namespace Dg.Core.Process;

public static partial class ProcessLauncher
{
    private static readonly TimeSpan LeaderTimeout = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan DefaultProbe = TimeSpan.FromMilliseconds(50);
    private static readonly UTF8Encoding Utf8 = new(false);

    public static ChildProcess StartGroup(ProcessStart start)
    {
        ArgumentNullException.ThrowIfNull(start);
        var info = BuildInfo(start, Resolve(start), SetsidWord.Group);
        info.RedirectStandardInput = start.Stdin != StdinMode.Inherit;
        info.RedirectStandardOutput = start.Stdout != OutputMode.Inherit;
        info.RedirectStandardError = start.Stderr != OutputMode.Inherit;
        if (info.RedirectStandardInput)
            info.StandardInputEncoding = Utf8;
        var process = Launch(info);
        try
        {
            AwaitGroupLeader(process);
            var pumps = new List<Task>(2);
            var stdout = Output(process, info.RedirectStandardOutput, start.Stdout, start.StdoutFile, error: false, pumps);
            var stderr = Output(process, info.RedirectStandardError, start.Stderr, start.StderrFile, error: true, pumps);
            if (info.RedirectStandardInput)
                pumps.Add(FeedStdin(process.StandardInput, start.Stdin == StdinMode.Text ? start.StdinText : null));
            return new ChildProcess(process, stdout, stderr, Task.WhenAll(pumps));
        }
        catch
        {
            process.Dispose();
            throw;
        }
    }

    public static int StartDetached(ProcessStart start)
    {
        ArgumentNullException.ThrowIfNull(start);
        var info = BuildInfo(start, Resolve(start), SetsidWord.Detach);
        var windows = OperatingSystem.IsWindows();
        info.RedirectStandardInput = windows;
        info.RedirectStandardOutput = windows;
        info.RedirectStandardError = windows;
        using var process = windows ? LaunchWithoutInheritedStdHandles(info) : Launch(info);
        AwaitGroupLeader(process);
        if (windows)
        {
            process.StandardInput.Close();
            _ = process.StandardOutput.BaseStream.CopyToAsync(Stream.Null);
            _ = process.StandardError.BaseStream.CopyToAsync(Stream.Null);
        }
        return process.Id;
    }

    public static void KillTree(int pid, TimeSpan grace, TimeSpan? probe = null)
    {
        ArgumentOutOfRangeException.ThrowIfLessThanOrEqual(pid, 1);
        if (OperatingSystem.IsWindows())
        {
            KillWindowsTree(pid);
            return;
        }
        if (!Signal(pid, Posix.SigTerm))
            return;
        var interval = probe ?? DefaultProbe;
        var clock = Stopwatch.StartNew();
        while (clock.Elapsed < grace)
        {
            Thread.Sleep(interval);
            if (!Signal(pid, 0))
                return;
        }
        Signal(pid, Posix.SigKill);
    }

    private static void AwaitGroupLeader(System.Diagnostics.Process process)
    {
        if (OperatingSystem.IsWindows())
            return;
        var clock = Stopwatch.StartNew();
        while (Posix.kill(-process.Id, 0) != 0 && !process.HasExited)
        {
            if (clock.Elapsed >= LeaderTimeout)
            {
                process.Kill();
                throw new ProcessLaunchException($"{process.StartInfo.FileName} did not become a process group leader");
            }
            Thread.Sleep(1);
        }
    }

    private static bool Signal(int group, int signal) => Posix.kill(-group, signal) == 0;

    private static void KillWindowsTree(int pid)
    {
        var info = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "taskkill.exe")) { UseShellExecute = false, CreateNoWindow = true };
        info.ArgumentList.Add("/T");
        info.ArgumentList.Add("/F");
        info.ArgumentList.Add("/PID");
        info.ArgumentList.Add(pid.ToString(System.Globalization.CultureInfo.InvariantCulture));
        using var taskkill = Launch(info);
        taskkill.WaitForExit();
    }

    private static string Resolve(ProcessStart start) =>
        (start.Environment is { } env ? ExecutableLookup.Which(start.Program, env) : ExecutableLookup.Which(start.Program))
        ?? throw new ProcessLaunchException($"cannot find executable {start.Program}");

    private static ProcessStartInfo BuildInfo(ProcessStart start, string program, string mode)
    {
        var info = OperatingSystem.IsWindows()
            ? new ProcessStartInfo(program)
            : SelfInfo(mode, program);
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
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
            if (!OperatingSystem.IsWindows())
                CarryHostVariables(info);
        }
        return info;
    }

    private static void CarryHostVariables(ProcessStartInfo info)
    {
        var carried = new List<string>();
        foreach (System.Collections.DictionaryEntry entry in Environment.GetEnvironmentVariables())
        {
            if (entry.Key is string name && name.StartsWith("DOTNET_ROOT", StringComparison.Ordinal) && !info.Environment.ContainsKey(name))
            {
                info.Environment[name] = entry.Value as string;
                carried.Add(name);
            }
        }
        if (carried.Count > 0)
            info.Environment[SetsidWord.UnsetVariable] = string.Join(',', carried);
    }

    private static ProcessStartInfo SelfInfo(string mode, string program)
    {
        var self = Environment.ProcessPath ?? throw new ProcessLaunchException("the process path is unknown");
        var info = new ProcessStartInfo(self);
        if (Path.GetFileNameWithoutExtension(self) == "dotnet")
            info.ArgumentList.Add(Environment.GetCommandLineArgs()[0]);
        info.ArgumentList.Add(SetsidWord.Name);
        info.ArgumentList.Add(mode);
        info.ArgumentList.Add(program);
        return info;
    }

    private static System.Diagnostics.Process Launch(ProcessStartInfo info)
    {
        try
        {
            return System.Diagnostics.Process.Start(info)
                ?? throw new ProcessLaunchException($"cannot start {info.FileName}");
        }
        catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or IOException or InvalidOperationException)
        {
            throw new ProcessLaunchException($"cannot start {info.FileName}: {ex.Message}", ex);
        }
    }

    private static Stream Output(
        System.Diagnostics.Process process,
        bool redirected,
        OutputMode mode,
        string? file,
        bool error,
        List<Task> pumps
    )
    {
        if (!redirected)
            return Stream.Null;
        var source = error ? process.StandardError.BaseStream : process.StandardOutput.BaseStream;
        if (mode != OutputMode.File)
            return source;
        var path = file ?? throw new ProcessLaunchException("file output mode needs a file path");
        pumps.Add(Pump(source, path));
        return Stream.Null;
    }

    private static async Task FeedStdin(StreamWriter writer, string? text)
    {
        try
        {
            if (text is not null)
                await writer.WriteAsync(text).ConfigureAwait(false);
            await writer.FlushAsync().ConfigureAwait(false);
        }
        catch (IOException) { }
        finally
        {
            try
            {
                writer.Close();
            }
            catch (IOException) { }
        }
    }

    private static async Task Pump(Stream source, string path)
    {
        await using var target = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite);
        await source.CopyToAsync(target).ConfigureAwait(false);
    }
}

using System.Globalization;
using System.Runtime.InteropServices;
using Dg.Core.Process;

namespace Dg.Core.Daemon;

public enum ProcessSignal
{
    Probe,
    Term,
    Kill,
}

public enum SignalResult
{
    Delivered,
    NotPermitted,
    NoSuchProcess,
    Failed,
}

/// <summary>The kill and taskkill seam of the lifecycle verbs.</summary>
public interface IProcessControl
{
    SignalResult Send(int pid, ProcessSignal signal);

    void Taskkill(int pid, bool tree);
}

public sealed class SystemProcessControl : IProcessControl
{
    public static SystemProcessControl Instance { get; } = new();

    private SystemProcessControl() { }

    public SignalResult Send(int pid, ProcessSignal signal)
    {
        if (OperatingSystem.IsWindows())
            return SendOnWindows(pid, signal);
        var number = signal switch
        {
            ProcessSignal.Probe => 0,
            ProcessSignal.Term => Posix.SigTerm,
            _ => Posix.SigKill,
        };
        if (Posix.kill(pid, number) == 0)
            return SignalResult.Delivered;
        return Marshal.GetLastPInvokeError() switch
        {
            Posix.NoSuchProcess => SignalResult.NoSuchProcess,
            Posix.NotPermitted => SignalResult.NotPermitted,
            _ => SignalResult.Failed,
        };
    }

    public void Taskkill(int pid, bool tree)
    {
        string[] arguments = tree
            ? ["/T", "/F", "/PID", pid.ToString(CultureInfo.InvariantCulture)]
            : ["/F", "/PID", pid.ToString(CultureInfo.InvariantCulture)];
        try
        {
            ProcessLauncher.Capture(new ProcessStart("taskkill", arguments), Timeout.InfiniteTimeSpan);
        }
        catch (ProcessLaunchException) { }
    }

    private static SignalResult SendOnWindows(int pid, ProcessSignal signal)
    {
        if (signal == ProcessSignal.Probe)
            return PidProbe.IsAlive(pid) ? SignalResult.Delivered : SignalResult.NoSuchProcess;
        try
        {
            using var process = System.Diagnostics.Process.GetProcessById(pid);
            process.Kill();
            return SignalResult.Delivered;
        }
        catch (ArgumentException)
        {
            return SignalResult.NoSuchProcess;
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception)
        {
            return SignalResult.Failed;
        }
    }
}

public static class ProcessSignals
{
    /// <summary>Pids 0 and 1 and every non-integer would signal a group or init, never one process.</summary>
    public static bool IsSignalablePid(double pid) => double.IsInteger(pid) && pid > 1;

    public static bool IsAlive(int pid, IProcessControl control)
    {
        ArgumentNullException.ThrowIfNull(control);
        return control.Send(pid, ProcessSignal.Probe) is SignalResult.Delivered or SignalResult.NotPermitted;
    }

    public static bool IsAlive(double pid, IProcessControl control) =>
        double.IsInteger(pid) && pid is >= int.MinValue and <= int.MaxValue && IsAlive((int)pid, control);
}

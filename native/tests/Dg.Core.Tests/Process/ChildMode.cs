#pragma warning disable CA2255
using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using Dg.Core.Process;

namespace Dg.Core.Tests.Process;

internal static class ChildMode
{
    [ModuleInitializer]
    internal static void Dispatch()
    {
        if (SetsidWord.TryRun(Environment.GetCommandLineArgs().AsSpan(1)) is { } setsidExit)
            Environment.Exit(setsidExit);
        if (ChildProcesses.ModeFrom(Environment.GetCommandLineArgs()) is not { } mode)
            return;
        Environment.Exit(Run(mode));
    }

    private static int Run(string mode)
    {
        switch (mode)
        {
            case ChildProcesses.Echo:
                Console.Out.Write(ChildProcesses.StdoutLine + "\n");
                Console.Error.Write(ChildProcesses.StderrLine + "\n");
                return ChildProcesses.EchoExitCode;
            case ChildProcesses.Cwd:
                Console.Out.Write(Directory.GetCurrentDirectory() + "\n");
                return 0;
            case ChildProcesses.Stdin:
                Console.Out.Write(Console.In.ReadToEnd());
                return 0;
            case ChildProcesses.Env:
                Console.Out.Write(
                    Environment.GetEnvironmentVariable(ChildProcesses.EnvKey) ?? ChildProcesses.EnvAbsent
                );
                Console.Out.Write("|" + (Environment.GetEnvironmentVariable("DG_CHILD_INHERITED") ?? ChildProcesses.EnvAbsent));
                return 0;
            case ChildProcesses.Sleep:
                Thread.Sleep(ChildProcesses.Lifetime);
                return 0;
            case ChildProcesses.IgnoreTerm:
                using (PosixSignalRegistration.Create(PosixSignal.SIGTERM, static context => context.Cancel = true))
                {
                    Announce(ChildProcesses.ReadyLine);
                    Thread.Sleep(ChildProcesses.Lifetime);
                }
                return 0;
            case ChildProcesses.Tree:
                using (var grandchild = StartGrandchild())
                {
                    Announce(ChildProcesses.GrandchildKey + grandchild.Id);
                    Thread.Sleep(ChildProcesses.Lifetime);
                }
                return 0;
            case ChildProcesses.DetachParent:
                var pid = ProcessLauncher.StartDetached(ChildProcesses.Start(ChildProcesses.Sleep));
                Announce(ChildProcesses.PidKey + pid);
                return 0;
            default:
                return 64;
        }
    }

    private static void Announce(string line)
    {
        Console.Out.Write(line + "\n");
        Console.Out.Flush();
    }

    private static System.Diagnostics.Process StartGrandchild()
    {
        var start = ChildProcesses.Start(ChildProcesses.Sleep);
        var info = new ProcessStartInfo(start.Program)
        {
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        foreach (var argument in start.Arguments)
            info.ArgumentList.Add(argument);
        return System.Diagnostics.Process.Start(info) ?? throw new InvalidOperationException("grandchild did not start");
    }
}
